import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ServerEntry, ServerTransport, UpstreamPrompt, UpstreamResource } from '@iss-ai/mcp-center-shared'
import type { McpProvider } from '@iss-ai/mcp-center-mcp-kit'
import type { OAuthTokenStore } from './auth.js'
import { HttpUpstream } from './http.js'
import { LocalUpstream } from './local.js'
import { StdioUpstream } from './stdio.js'

export * from './auth.js'

/** 上游报出的一个工具；`inputSchema` / `outputSchema` 是原样透传的 JSON Schema。 */
export interface UpstreamTool {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  annotations?: Record<string, unknown>
}

/**
 * 一切已注册 MCP 的统一抽象：内置执行器、stdio 子进程、远程 HTTP 服务都实现它。
 *
 * 网关只依赖这个接口，因此「注册一个新 MCP」不需要改路由或协议层。
 */
export interface Upstream {
  readonly id: string
  readonly transport: ServerTransport
  /**
   * 本机执行器会自己做操作级策略判定（命令 / 路径），网关不再重复拦截；
   * 其余上游由网关统一走插件 `intercept`。
   */
  readonly selfGuarded: boolean
  listTools(signal?: AbortSignal): Promise<UpstreamTool[]>
  /**
   * 订阅上游的 `notifications/tools/list_changed`。不支持的上游（内置执行器）可以不实现。
   * 回调只表示「清单变了」，重新拉取由发现层负责。
   */
  onToolsChanged?(listener: () => void): void
  /**
   * 另外两类能力面：资源与提示词。只用于控制台展示，网关不转发。
   * 上游没声明对应能力时返回空数组（而不是抛错），否则每条普通 MCP 都会
   * 在详情里顶着一条「不支持」的红色错误。
   */
  listResources?(signal?: AbortSignal): Promise<UpstreamResource[]>
  listPrompts?(signal?: AbortSignal): Promise<UpstreamPrompt[]>
  callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult>
  close(): Promise<void>
}

export interface UpstreamDeps {
  /** 内置源：按注册项 id 取各自的工具集 provider；未装配时返回 undefined。 */
  builtin(id: string): McpProvider | undefined
  /** 未单独配置超时的 MCP 使用的系统默认超时（ms）。 */
  defaultTimeoutMs?: () => number
  /** 上游 OAuth 2.1 令牌与客户端信息存储。 */
  oauthStore?: OAuthTokenStore
  /** 上游 OAuth 回调地址提供器。 */
  oauthRedirectUrl?: () => string
}

export function createUpstream(entry: ServerEntry, deps: UpstreamDeps): Upstream {
  switch (entry.transport) {
    case 'builtin': {
      const provider = deps.builtin(entry.id)
      if (!provider) throw new Error(`内置源 ${entry.id} 未装配：检查应用层的 mcps 列表`)
      return new LocalUpstream(entry, provider)
    }
    case 'stdio':
      return new StdioUpstream(entry, deps.defaultTimeoutMs)
    case 'http':
    case 'sse':
      return new HttpUpstream(entry, deps.defaultTimeoutMs, deps.oauthStore, deps.oauthRedirectUrl)
    default:
      throw new Error(`不支持的传输方式：${String((entry as ServerEntry).transport)}`)
  }
}
