import type { EndpointAuthConfig } from './auth.js'

/**
 * 上游 MCP 注册项。
 *
 * mcp-center 不关心上游是本地进程、远程 HTTP 服务还是内置执行器：
 * 只要它能在 `tools/list` 里报出工具、并在 `tools/call` 里执行，就能注册进来，
 * 由网关统一聚合、按 `id__tool` 命名对外暴露。
 */
export type ServerTransport = 'builtin' | 'stdio' | 'http' | 'sse'

/** 工具名前缀与 id 都遵循这个规则，避免和 `__` 分隔符冲突。 */
export const SERVER_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/

export const TOOL_SEPARATOR = '__'

export interface ServerToolFilter {
  /** 非空时只暴露其中的工具，支持 `*` 通配；优先级低于 deny。 */
  allow?: string[]
  /** 命中的工具一律不暴露。 */
  deny?: string[]
}

/** 远程 HTTP / SSE 上游的认证方式。 */
export type UpstreamAuth =
  | { type: 'none' }
  | { type: 'bearer'; token: string }
  | {
      type: 'api-key'
      /** 放置位置：请求头（默认）或查询参数。 */
      in?: 'header' | 'query'
      /** 请求头名称，默认 X-API-Key。 */
      header?: string
      /** 请求头前缀（例如 Token / ApiKey），可选。 */
      prefix?: string
      /** 查询参数名，默认 api_key。 */
      queryParam?: string
      value: string
    }
  | { type: 'basic'; username: string; password: string }
  | {
      type: 'oauth'
      clientId?: string
      clientSecret?: string
      scopes?: string[]
      redirectUrl?: string
    }

export interface ServerEntry {
  /** 稳定标识，同时是对外工具名的前缀。 */
  id: string
  name: string
  description?: string
  transport: ServerTransport
  /** 是否连接与发现；关闭后不占用进程与连接。 */
  enabled: boolean
  /** 是否通过网关对外暴露；关闭后仍可发现，但不出现在目录里。 */
  expose: boolean
  /** stdio：启动命令。 */
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  /** http / sse：上游地址。 */
  url?: string
  headers?: Record<string, string>
  /** http / sse：结构化上游认证配置（Bearer / API Key / Basic / OAuth 2.1）。 */
  auth?: UpstreamAuth
  /** 该 MCP 自带 HTTP 出口（`/mcp/<id>`）的认证策略；省略时默认 `local-open` + `allowOAuth: true`。 */
  exitAuth?: EndpointAuthConfig
  tools?: ServerToolFilter
  tags?: string[]
  /** 单次连接与调用超时（ms）；未配置时沿用系统设置中的 MCP 默认超时。 */
  timeoutMs?: number
  createdAt: string
  updatedAt: string
}

/** 注册接口的输入：id 可由服务端生成，时间戳与默认值由注册表补齐。 */
export type ServerInput = Omit<ServerEntry, 'createdAt' | 'updatedAt' | 'timeoutMs'> &
  Partial<Pick<ServerEntry, 'timeoutMs' | 'enabled' | 'expose' | 'transport'>> & { id?: string }

export type ServerStatus = 'idle' | 'connecting' | 'ready' | 'auth_required' | 'error' | 'disabled'

/** 上游的运行态，与静态注册项分开：注册项来自配置，运行态来自发现。 */
export interface ServerState {
  id: string
  status: ServerStatus
  toolCount: number
  lastError?: string
  /** OAuth 2.1 需要用户授权时的浏览器授权地址。 */
  authUrl?: string
  lastConnectedAt?: string
  lastRefreshAt?: string
  latencyMs?: number
}
