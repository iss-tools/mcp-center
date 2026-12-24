import { AsyncLocalStorage } from 'node:async_hooks'
import {
  DECISION_WEIGHT,
  sanitizeArguments,
  type AppConfig,
  type Decision,
  type Operation
} from '@iss-ai/mcp-center-shared'
import type { CallContext, ExplainResult, GuardContext, GuardResult, PluginHost } from '@iss-ai/mcp-center-plugin-sdk'
import type { ApprovalQueue } from '../approvals/index.js'
import type { AuditStore } from '../audit/logger.js'

export class PolicyError extends Error {
  constructor(
    message: string,
    readonly outcome: 'denied' | 'not-approved' | 'expired'
  ) {
    super(message)
    this.name = 'PolicyError'
  }
}

export interface PipelineDeps {
  logger: AuditStore
  approvals: ApprovalQueue
  config(): AppConfig
  host: PluginHost
}

/**
 * 一次调用的判定会话。
 *
 * 同一次调用可能判两次（网关段 + 执行器段），但只允许产生一个结论、一次审批。
 * `enforced` 记住已经生效过的档位：更宽或同档的结论不再重复排队。
 */
interface Session {
  call: CallContext
  results: GuardResult[]
  enforced?: Decision
  /** 串行化同一会话内的并发判定与审批，防止并发调用各自弹窗或抢先写入 enforced。 */
  chain: Promise<void>
}

/**
 * 拦截管线：插件判定 → 合并 → 审计 → 人工审批。
 *
 * 所有来源走同一条路：网关先判一次（只有 serverId / tool / arguments），内置执行器
 * 在动手之前把 operation / command / targetPath 补进同一个上下文再判一次。两段结论
 * 取最严格者，`ask` 只进一次审批队列——这正是「统一机制」与「两层各自判定」的区别。
 */
export class Pipeline {
  /** 把网关段与执行器段串成一次判定；内置工具的 authorize 靠它找到当前会话。 */
  private readonly als = new AsyncLocalStorage<Session>()

  constructor(private readonly deps: PipelineDeps) {}

  /** 当前正在执行的工具调用所属会话的工作目录（若存在）。 */
  currentCwd(): string | undefined {
    return this.als.getStore()?.call.cwd
  }

  /** 只看结论、不触发审批，供 `policy_check` 与试算接口使用。 */
  async evaluate(context: GuardContext | CallContext): Promise<GuardResult> {
    return this.deps.host.intercept(this.toCall(context), this.deps.config().plugins)
  }

  /** 试算：结论 + 命中规则 + 判定过程。 */
  async explain(context: GuardContext | CallContext): Promise<ExplainResult> {
    return this.deps.host.explain(this.toCall(context), this.deps.config().plugins)
  }

  /**
   * 网关段：判定后执行 `fn`。`deny` 在触达上游之前就抛出；对 selfGuarded 的内置上游，
   * `pre` 阶段的 `ask` 推迟到 `settle`（带完整 command/targetPath）再触发审批，
   * 若工具体未调用 authorize 则在返回前补做审批。
   */
  async run<T>(call: CallContext, fn: () => Promise<T>): Promise<T> {
    const session: Session = { call, results: [], chain: Promise.resolve() }
    const pre = await this.deps.host.intercept({ ...call, phase: 'pre' }, this.deps.config().plugins)
    session.results.push(pre)
    const deferAsk = call.transport === 'builtin' && pre.decision === 'ask'
    if (!deferAsk) {
      await this.apply(session, call)
    }
    const value = await this.als.run(session, fn)
    if (deferAsk && !session.enforced) {
      await this.apply(session, call)
    }
    return value
  }

  /**
   * 执行器段：把本机细节并进当前会话再判一次。
   *
   * 没有会话时（直接调用、单测）自成一次判定，语义与网关入口一致。
   */
  async authorize(detail: GuardContext, tool?: string): Promise<void> {
    const session = this.als.getStore()
    if (!session) {
      const call = this.toCall(detail, tool)
      const result = await this.deps.host.intercept({ ...call, phase: 'settle' }, this.deps.config().plugins)
      await this.apply({ call, results: [result], chain: Promise.resolve() }, call)
      return
    }

    const call: CallContext = {
      ...session.call,
      cwd: detail.cwd || session.call.cwd,
      operation: detail.operation,
      command: detail.command,
      targetPath: detail.targetPath,
      phase: 'settle'
    }
    const result = await this.deps.host.intercept(call, this.deps.config().plugins)
    session.results.push(result)
    await this.apply(session, call)
  }

  /** 合并两段结论，必要时审计与审批；按会话串行执行，且仅在 enforce 成功后记录 enforced。 */
  private apply(session: Session, call: CallContext): Promise<void> {
    const next = session.chain
      .catch(() => undefined)
      .then(async () => {
        const merged = session.results.reduce((worst, item) =>
          DECISION_WEIGHT[item.decision] < DECISION_WEIGHT[worst.decision] ? item : worst
        )

        if (session.enforced && DECISION_WEIGHT[merged.decision] >= DECISION_WEIGHT[session.enforced]) {
          return
        }
        await this.enforce(merged, call)
        session.enforced = merged.decision
      })
    session.chain = next
    return next
  }

  private async enforce(result: GuardResult, call: CallContext): Promise<GuardResult> {
    const tool = call.qualifiedTool || call.tool
    const operation: Operation = call.operation ?? 'execute'
    const safeArgs = sanitizeArguments(call.arguments)
    const base = {
      tool,
      operation,
      serverId: call.serverId,
      decision: result.decision,
      ruleId: result.ruleId,
      command: call.command,
      target: call.targetPath,
      arguments: safeArgs,
      principal: call.principal,
      message: result.reason,
      level: 'audit' as const
    }

    if (result.decision === 'allow') {
      // 命中放行规则才记一条：没有任何规则参与的调用由网关的执行日志覆盖，
      // 否则每次调用都会多写一行没有信息量的审计。
      if (result.ruleId) this.deps.logger.log({ ...base, approved: true })
      return result
    }

    if (result.decision === 'deny') {
      this.deps.logger.log({ ...base, level: 'warn', approved: false })
      throw new PolicyError(`策略拒绝：${result.reason}`, 'denied')
    }

    const { approval, wait } = this.deps.approvals.request(
      {
        tool,
        operation,
        serverId: call.serverId,
        cwd: call.cwd,
        reason: result.reason,
        command: call.command,
        targetPath: call.targetPath,
        arguments: safeArgs,
        ruleId: result.ruleId,
        clientSource: call.clientSource,
        sessionId: call.sessionId,
        principal: call.principal
      },
      this.deps.config().approvalTimeoutMs
    )

    this.deps.logger.log({
      ...base,
      level: 'info',
      message: `等待人工审批：${result.reason}`,
      approvalId: approval.id
    })

    const allowed = await wait
    if (!allowed) {
      const outcome = approval.status === 'expired' ? 'expired' : 'not-approved'
      this.deps.logger.log({
        ...base,
        level: 'warn',
        approved: false,
        message: outcome === 'expired' ? '审批超时，操作已取消' : '用户拒绝了该操作',
        approvalId: approval.id
      })
      throw new PolicyError(outcome === 'expired' ? '审批超时，操作已取消' : '用户拒绝了该操作', outcome)
    }

    this.deps.logger.log({
      ...base,
      level: 'audit',
      approved: true,
      message: '用户已批准该操作',
      approvalId: approval.id
    })
    return { ...result, decision: 'allow' }
  }

  /** 诊断工具与服务端试算只给得出 GuardContext，这里补成统一上下文。 */
  private toCall(context: GuardContext | CallContext, tool?: string): CallContext {
    if ('transport' in context && 'qualifiedTool' in context) {
      return context
    }
    const name = tool ?? context.tool ?? 'local'
    return {
      serverId: context.serverId ?? 'center',
      serverName: context.serverId ?? 'center',
      transport: 'builtin',
      tool: name,
      qualifiedTool: name,
      arguments: {},
      cwd: context.cwd,
      operation: context.operation,
      command: context.command,
      targetPath: context.targetPath,
      phase: 'settle'
    }
  }
}
