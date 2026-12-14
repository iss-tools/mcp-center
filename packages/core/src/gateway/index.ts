import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import {
  endpointAllowsTool,
  sanitizeArguments,
  splitQualifiedTool,
  summarizeToolResult,
  type CatalogTool
} from '@iss-ai/mcp-center-shared'
import type { AuditLogger } from '../audit/logger.js'
import { toolAllowed, type Discovery } from '../discovery/index.js'
import { isFlatView, viewTools, type ToolView } from '../endpoint/index.js'
import { PolicyError, type Pipeline } from '../pipeline/index.js'
import type { ServerRegistry } from '../registry/index.js'

export interface GatewayDeps {
  registry: ServerRegistry
  discovery: Discovery
  pipeline: Pipeline
  logger: AuditLogger
  /** 内置执行器的工作区；网关级拦截拿它当 cwd，而不是网关所在进程的 cwd。 */
  workspace(): string
}

export interface CallOptions {
  /**
   * 调试调用：跳过「是否暴露」「工具白名单/黑名单」这两道对外闸门。
   * 只对不带出口视图的调用有效——带 view 就是在模拟真实客户端，必须严格。
   */
  debug?: boolean
}

function fail(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

/**
 * 网关：把注册表 + 发现结果合成一个对外 MCP 工具面。
 *
 * 对外工具名统一是 `<serverId>__<tool>`，调用时按注册表回填上游与原始工具名，
 * 再做暴露范围校验、插件拦截，最后转发给上游。网关本身不缓存工具参数，
 * 上游的 JSON Schema 原样透传，避免二次转换出错。
 */
export class Gateway {
  constructor(private readonly deps: GatewayDeps) {}

  /**
   * 对外工具列表。传 `view` 时按出口投影（源范围、工具过滤、是否去前缀），
   * 不传就是全量目录——控制台与审计用它看「总共有哪些工具」。
   */
  listTools(view?: ToolView): CatalogTool[] {
    const catalog = this.deps.discovery.catalog()
    return view ? viewTools(view, catalog) : catalog
  }

  toolNames(view?: ToolView): string[] {
    return this.listTools(view).map((tool) => tool.qualified)
  }

  /**
   * 把客户端传来的名字解析成「哪个源 + 哪个原始工具」。
   *
   * 扁平命名出口（单源或多源 `naming: 'flat'`）优先按目录顺序匹配裸名，
   * 匹配不上再按限定名解析（兼容旧调用方）；单源扁平出口在目录尚未填充时，
   * 对不含 `__` 的裸名回退到唯一源，保证懒连接可用。
   */
  private resolveToolName(name: string, view?: ToolView): { serverId: string; tool: string } | null {
    const trimmed = name.trim()
    if (!trimmed) return null
    if (view && isFlatView(view)) {
      const included = new Set(view.sources)
      const matched = this.deps.discovery.catalog().find((tool) => included.has(tool.serverId) && tool.tool === trimmed)
      if (matched) return { serverId: matched.serverId, tool: matched.tool }
      const split = splitQualifiedTool(trimmed)
      if (split) return split
      if (view.sources.length === 1) {
        return { serverId: view.sources[0], tool: trimmed }
      }
      return null
    }
    return splitQualifiedTool(trimmed)
  }

  async callTool(
    qualified: string,
    args: Record<string, unknown>,
    view?: ToolView,
    options?: CallOptions
  ): Promise<CallToolResult> {
    const parsed = this.resolveToolName(qualified, view)
    if (!parsed) {
      return fail(`未知工具：${qualified}（网关工具名格式为 serverId__tool）`)
    }

    const entry = this.deps.registry.get(parsed.serverId)
    if (!entry) return fail(`未注册的 MCP：${parsed.serverId}`)
    if (!entry.enabled) return fail(`MCP ${entry.id} 已停用`)
    // 调试入口（控制台的「工具调试」）可以调没暴露的工具——否则用户没法验证
    // 一条刚注册、还没打开的 MCP。它只跳过「对外可见性」这两道闸：停用的 MCP
    // 依然连不上，按出口视角调用（view 存在）也依然严格，因为那是在模拟客户端。
    const debug = options?.debug === true && !view
    if (!entry.expose && !debug) return fail(`MCP ${entry.id} 未对外暴露`)
    if (!toolAllowed(entry, parsed.tool) && !debug) {
      return fail(`工具 ${parsed.tool} 不在 MCP ${entry.id} 的暴露范围内`)
    }
    // 出口范围内校验：同一个工具可能对 A 出口可见、对 B 出口不可见，
    // 客户端拿到的是出口的工具清单，越界调用必须在这里挡住而不是靠客户端自觉。
    if (view && !view.sources.includes(entry.id)) {
      return fail(`工具 ${parsed.tool} 不属于出口 ${view.endpoint.id}`)
    }
    if (view && !endpointAllowsTool(view.endpoint, parsed.tool, entry.id)) {
      return fail(`工具 ${parsed.tool} 被子出口 ${view.endpoint.id} 的过滤规则排除`)
    }

    const started = Date.now()
    try {
      // 所有来源走同一条判定。内置执行器会在动手之前把 operation / command /
      // targetPath 补进这次会话再判一次（`pipeline.authorize`），两段结论合并、
      // 审批只排一次；外部上游没有第二段，这里给出的就是最终结论。
      const call = {
        serverId: entry.id,
        serverName: entry.name,
        transport: entry.transport,
        tool: parsed.tool,
        qualifiedTool: qualified,
        arguments: args ?? {},
        cwd: this.deps.workspace()
      }

      const result = await this.deps.pipeline.run(call, async () => {
        const upstream = await this.deps.discovery.upstreamFor(entry)
        return upstream.callTool(parsed.tool, args ?? {})
      })

      if (entry.transport !== 'builtin') {
        this.deps.logger.log({
          level: result.isError ? 'warn' : 'info',
          tool: qualified,
          serverId: entry.id,
          operation: 'execute',
          arguments: sanitizeArguments(args),
          result: summarizeToolResult(result),
          message: result.isError ? 'MCP 工具返回错误' : 'MCP 工具调用完成',
          durationMs: Date.now() - started
        })
      }
      return result
    } catch (error) {
      if (error instanceof PolicyError) return fail(error.message)
      const message = error instanceof Error ? error.message : String(error)
      // 异常通常意味着连接已经坏了（stdio 进程退出、HTTP 断链）：丢掉连接，
      // 下一次调用按懒连接重建，不必等用户手动刷新。
      if (entry.transport !== 'builtin') await this.deps.discovery.invalidate(entry.id)
      if (entry.transport !== 'builtin') {
        this.deps.logger.log({
          level: 'error',
          tool: qualified,
          serverId: entry.id,
          operation: 'execute',
          arguments: sanitizeArguments(args),
          result: message,
          message,
          durationMs: Date.now() - started
        })
      }
      return fail(`MCP ${entry.id} 调用 ${parsed.tool} 失败：${message}`)
    }
  }
}
