import {
  DECISION_WEIGHT,
  type Decision,
  type DecisionResult,
  type Operation,
  type ServerTransport
} from '@iss-ai/mcp-center-shared'

/**
 * 一次本机操作（读写文件、执行命令）的补充细节。
 *
 * 它不再是独立的判定入口：核心会把这里给出的字段并进同一次调用的
 * `CallContext`，插件只看到一个上下文、只产出一个结论。
 */
export interface GuardContext {
  operation: GuardOperation
  /** 调用发生的工作目录，相对路径按它解析。 */
  cwd: string
  /** `execute` 操作必填。 */
  command?: string
  /** 文件操作的目标路径。 */
  targetPath?: string
  /** 所属上游，本机执行器为 `local`。 */
  serverId?: string
  /** MCP 工具名，仅用于审计。 */
  tool?: string
}

export type GuardOperation = Operation

export type GuardDecision = Decision

export type GuardResult = DecisionResult

/**
 * 一次工具调用的统一上下文。
 *
 * 形如「谁在调哪条上游的哪个工具」的字段任何来源都有；`operation` / `command` /
 * `targetPath` 只有内置执行器能给出，所以它们是可选的。统一成一份上下文之后，
 * 插件只需要实现一个 `intercept`，缺失的字段自然为 `undefined`。
 *
 * 判定分两段：`pre` 在网关（所有来源），`settle` 在内置执行器动手之前（补上本机
 * 细节）。两段结论按最严格者合并，`ask` 只排一次审批。
 */
export interface CallContext {
  serverId: string
  serverName: string
  transport: ServerTransport
  /** 上游原始工具名。 */
  tool: string
  /** 对外暴露的工具名 `serverId__tool`。 */
  qualifiedTool: string
  arguments: Record<string, unknown>
  cwd: string
  operation?: GuardOperation
  command?: string
  targetPath?: string
  /** 判定阶段；缺省按 `pre` 处理。 */
  phase?: 'pre' | 'settle'
}

/** 试算时的单步结论，用来解释「为什么是这个结果」。 */
export interface ExplainStep {
  label: string
  decision: Decision
  detail?: string
  ruleId?: string
}

/** 试算结果：结论 + 命中规则 + 判定过程，不触发审批、不执行任何操作。 */
export interface ExplainResult {
  decision: Decision
  reason: string
  ruleId?: string
  steps: ExplainStep[]
}

/** 插件默认配置和归一化时需要的上下文。 */
export interface PluginContext {
  workspace: string
  /** 上一次的工作区，用于把「只授权了旧工作区」的默认配置跟随到新工作区。 */
  previousWorkspace?: string
}

/**
 * 插件可以贡献自己的配置：默认值、归一化与展示摘要。
 * 核心只把它当作不透明对象存取，不解释字段含义。
 */
export interface PluginConfigContribution<TConfig = unknown> {
  defaults(context: PluginContext): TConfig
  normalize(raw: unknown, fallback: TConfig, context: PluginContext): TConfig
  describe?(config: TConfig): { enabled: boolean; summary?: string }
}

/**
 * 插件契约。
 *
 * - `intercept`：唯一判定入口。每个注册上游（内置执行器与 stdio / http / 中继）
 *   的每次工具调用都会走它；返回 `ask` 时由核心转成一次人工审批。
 * - `authorize`：旧的操作级钩子，仅在插件没有实现 `intercept` 时作为回退，保留
 *   是为了不打断已有的第三方插件。
 * - `explain`：试算。同样的上下文、同样的规则，但只返回结论与过程。
 *
 * 三个钩子都是可选的：没实现的那个不参与判定。
 */
export interface CenterPlugin<TConfig = unknown> {
  name: string
  version: string
  description: string
  config?: PluginConfigContribution<TConfig>
  intercept?(context: CallContext, config: TConfig): GuardResult | Promise<GuardResult>
  /** @deprecated 用 `intercept` 代替；核心只在它缺席时回退到这里。 */
  authorize?(context: GuardContext, config: TConfig): GuardResult | Promise<GuardResult>
  explain?(context: CallContext, config: TConfig): ExplainResult | Promise<ExplainResult>
}

export interface PluginSummary {
  name: string
  version: string
  description: string
  enabled: boolean
  summary?: string
}

export {
  DECISION_WEIGHT,
  isInside,
  matchesToolPattern,
  qualifyTool,
  splitQualifiedTool,
  TOOL_SEPARATOR
} from '@iss-ai/mcp-center-shared'
export * from './path.js'

/** 多插件结论取最严格的一档；插件抛错按 deny 处理（失败关闭）。 */
function strictest(results: GuardResult[]): GuardResult {
  return results.reduce((current, next) =>
    DECISION_WEIGHT[next.decision] < DECISION_WEIGHT[current.decision] ? next : current
  )
}

/**
 * 插件注册表：核心只依赖这一层，不 import 任何具体插件。
 *
 * 新增插件只需要在注册表里加一行；配置由插件自己声明，核心不解释字段。
 */
export class PluginHost {
  private readonly registered: CenterPlugin<any>[]

  constructor(plugins: CenterPlugin<any>[]) {
    const seen = new Set<string>()
    for (const plugin of plugins) {
      if (!plugin.name?.trim()) throw new Error('插件缺少 name')
      if (seen.has(plugin.name)) throw new Error(`插件重名：${plugin.name}`)
      seen.add(plugin.name)
    }
    this.registered = [...plugins]
  }

  list(): CenterPlugin<any>[] {
    return [...this.registered]
  }

  defaults(context: PluginContext): Record<string, unknown> {
    const configs: Record<string, unknown> = {}
    for (const plugin of this.registered) {
      if (!plugin.config) continue
      configs[plugin.name] = plugin.config.defaults(context)
    }
    return configs
  }

  /** 逐插件归一化；未注册插件遗留的配置会被丢弃，避免陈旧键一直留在文件里。 */
  normalize(
    raw: Record<string, unknown>,
    fallback: Record<string, unknown>,
    context: PluginContext
  ): Record<string, unknown> {
    const configs: Record<string, unknown> = {}
    for (const plugin of this.registered) {
      if (!plugin.config) continue
      const previous = fallback[plugin.name] ?? plugin.config.defaults(context)
      configs[plugin.name] = plugin.config.normalize(raw[plugin.name], previous, context)
    }
    return configs
  }

  summary(configs: Record<string, unknown>): PluginSummary[] {
    return this.registered.map((plugin) => {
      const config = configs[plugin.name] ?? plugin.config?.defaults({ workspace: '' })
      const described = plugin.config?.describe && config !== undefined ? plugin.config.describe(config) : undefined
      return {
        name: plugin.name,
        version: plugin.version,
        description: plugin.description,
        enabled: described?.enabled ?? true,
        summary: described?.summary
      }
    })
  }

  /**
   * 统一判定。没有任何插件参与时默认放行，
   * 因为「没装策略插件」等价于不做限制。
   */
  async intercept(context: CallContext, configs: Record<string, unknown>): Promise<GuardResult> {
    return this.collect(context, configs)
  }

  /** 旧名字，保留给 `policy_check` 之类的只读诊断入口。 */
  async evaluate(context: CallContext, configs: Record<string, unknown>): Promise<GuardResult> {
    return this.intercept(context, configs)
  }

  /** 试算：把每个插件给出的判定过程摊平成一条链，结论取最严格者。 */
  async explain(context: CallContext, configs: Record<string, unknown>): Promise<ExplainResult> {
    const results: ExplainResult[] = []
    for (const plugin of this.registered) {
      if (!plugin.explain) continue
      const config = configs[plugin.name] ?? plugin.config?.defaults({ workspace: context.cwd })
      try {
        const explained = await plugin.explain(context, config)
        results.push({
          ...explained,
          steps: [{ label: plugin.name, decision: explained.decision }, ...explained.steps]
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        results.push({
          decision: 'deny',
          reason: `插件 ${plugin.name} 试算失败：${message}`,
          steps: [{ label: plugin.name, decision: 'deny', detail: message }]
        })
      }
    }

    if (results.length === 0) {
      return { decision: 'allow', reason: '没有插件对该调用施加限制', steps: [] }
    }
    const merged = strictest(results)
    const owner = results.find((item) => item.decision === merged.decision) ?? results[0]
    return { ...owner, decision: merged.decision, steps: results.flatMap((item) => item.steps) }
  }

  private async collect(context: CallContext, configs: Record<string, unknown>): Promise<GuardResult> {
    const results: GuardResult[] = []
    for (const plugin of this.registered) {
      const config = configs[plugin.name] ?? plugin.config?.defaults({ workspace: context.cwd })
      try {
        if (plugin.intercept) {
          results.push(await plugin.intercept(context, config))
          continue
        }
        // 兼容只实现了旧钩子的插件：它有 operation 才有意义。
        if (plugin.authorize && context.operation) {
          results.push(await plugin.authorize(context as never, config))
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return { decision: 'deny', reason: `插件 ${plugin.name} 校验失败：${message}` }
      }
    }

    if (results.length === 0) {
      return { decision: 'allow', reason: '没有插件对该调用施加限制' }
    }
    return strictest(results)
  }
}
