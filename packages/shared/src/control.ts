import type { ApiKeyPublic, ApiKeyScope } from './api-key.js'
import type { OAuthGrantPublic, PendingOAuthAuthorization } from './auth.js'
import type { CatalogTool as SharedCatalogTool } from './catalog.js'
import type { AppConfig as SharedAppConfig } from './config.js'
import type { Endpoint, EndpointNaming, EndpointSummary } from './endpoint.js'
import type { Decision, Operation } from './policy.js'
import type { ServerEntry as SharedServerEntry, ServerState, ServerToolFilter } from './registry.js'
import type { ApprovalRequest, IngressStatus, LogEntry, StatePayload as SharedStatePayload } from './status.js'

export type GuardField = 'operation' | 'command' | 'path'
export type PathScope = 'inside' | 'outside' | 'readonly'
export type RootsMode = 'dynamic' | 'strict' | 'unrestricted'

export interface ApprovalGrantRoot {
  scope: 'session' | 'permanent'
  path?: string
}

export interface PolicyMatch {
  mcp?: string[]
  tool?: string[]
  operation?: Operation[]
  command?: string
  path?: PathScope
}

export interface PolicyRule {
  id: string
  note?: string
  enabled?: boolean
  match: PolicyMatch
  decision: Decision
}

export interface PathRoot {
  path: string
  mode: 'rw' | 'ro'
}

export interface PolicyConfig {
  version: 2
  enabled: boolean
  defaultDecision: Decision
  rules: PolicyRule[]
  roots: PathRoot[]
  rootsMode: RootsMode
  trustClientRoots: boolean
  protectSensitivePaths: boolean
  outsideRoots: Decision
  enforceReadOnlyRoots: boolean
}

export interface PolicyExplainStep {
  label: string
  decision: Decision
  detail?: string
  ruleId?: string
}

export interface PolicyExplain {
  decision: Decision
  reason: string
  ruleId?: string
  steps: PolicyExplainStep[]
  operation?: Operation | null
  target?: { server: string | null; tool: string; qualified: string }
}

export interface PolicyStat {
  ruleId: string
  count: number
  decision: Decision
  lastAt: string
  lastTool: string
  lastServer?: string
}

export interface ConsoleCommandRecord {
  id: string
  time: string
  updatedAt: string
  command: string
  cwd: string
  mode: 'foreground' | 'background'
  status: 'running' | 'done' | 'failed' | 'timeout'
  exitCode?: number | null
  durationMs?: number
  pid?: number
  outputPreview?: string
  truncated?: boolean
}

export interface CommandHistoryPayload {
  dates: string[]
  commands: ConsoleCommandRecord[]
}

export interface ServerToolDetail {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
}

export interface ServerResource {
  uri: string
  name: string
  title?: string
  description?: string
  mimeType?: string
}

export interface ServerPrompt {
  name: string
  title?: string
  description?: string
  arguments?: { name: string; description?: string; required?: boolean }[]
}

export interface ServerCapabilities {
  tools: ServerToolDetail[]
  resources: ServerResource[]
  prompts: ServerPrompt[]
  guard: GuardField[]
}

export interface ConsoleServerEntry extends SharedServerEntry {
  state?: ServerState
  endpoint?: { path: string; enabled: boolean; toolCount: number }
  toolNames?: string[]
  capabilities?: ServerCapabilities
}

export type ConsoleAppConfig = Omit<SharedAppConfig, 'servers' | 'endpoints'> & {
  servers?: ConsoleServerEntry[]
  endpoints?: Endpoint[]
}

export type ConsoleCatalogTool = Omit<SharedCatalogTool, 'inputSchema'> & {
  inputSchema?: Record<string, unknown>
}

export interface ToolCallResponse {
  ok: boolean
  target: { server?: string; endpoint?: string; tool: string; qualified?: string }
  durationMs: number
  result: {
    content?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>
    isError?: boolean
    structuredContent?: unknown
  }
}

export interface EndpointToolsPayload {
  endpoint: { id: string; name: string; kind: 'mcp' | 'group'; naming: EndpointNaming } | null
  tools: ConsoleCatalogTool[]
}

export type TranslateProvider = 'google' | 'edge' | 'cache' | 'none'

export interface ToolTranslateInput {
  targetLang: string
  texts: string[]
}

export interface ToolTranslateResponse {
  ok: boolean
  targetLang: string
  translations: string[]
  provider: TranslateProvider
  cached: number
  translated: number
  error?: string
}

export type ConsoleStatePayload = Omit<SharedStatePayload, 'config' | 'catalog'> & {
  config: ConsoleAppConfig
  catalog: ConsoleCatalogTool[]
}

export interface McpCenterApiErrorOptions {
  status: number
  code?: string
  url?: string
  details?: unknown
}

export class McpCenterApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly url?: string
  readonly details?: unknown

  constructor(message: string, options: McpCenterApiErrorOptions) {
    super(message)
    this.name = 'McpCenterApiError'
    this.status = options.status
    this.code = options.code
    this.url = options.url
    this.details = options.details
  }
}

/** 所有控制台 HTTP / WS 端点路径映射，支持按需部分或全部覆写。 */
export interface CenterApiEndpoints {
  state: string
  approvals: string
  resolveApproval: (id: string) => string
  config: string
  relayAction: (action: 'connect' | 'disconnect' | 'reconnect') => string
  rotateChannel: string
  localRelayAction: (action: 'start' | 'stop') => string
  ingressAuthLogin: string
  ingressTunnelStart: string
  ingressTunnelStop: string
  ingressCustom: string
  ingressLocal: string
  ingressTest: string
  logs: string
  commands: string
  servers: string
  importServers: string
  serverById: (id: string) => string
  refreshServer: (id: string) => string
  serverOAuthStart: (id: string) => string
  serverOAuthRevoke: (id: string) => string
  endpoints: string
  endpointById: (id: string) => string
  tools: string
  callTool: string
  translateTools: string
  evaluatePolicy: string
  policyStats: string
  apiKeys: string
  apiKeyById: (id: string) => string
  oauthGrants: string
  oauthGrantById: (id: string) => string
  oauthPending: string
  oauthResolvePending: (id: string) => string
  openApiSpec: string
  ws: string
}

export const DEFAULT_API_ENDPOINTS: CenterApiEndpoints = {
  state: '/api/state',
  approvals: '/api/approvals',
  resolveApproval: (id) => `/api/approvals/${encodeURIComponent(id)}`,
  config: '/api/config',
  relayAction: (action) => `/api/relay/${action}`,
  rotateChannel: '/api/relay/rotate-channel',
  localRelayAction: (action) => `/api/relay/local/${action}`,
  ingressAuthLogin: '/api/ingress/auth/login',
  ingressTunnelStart: '/api/ingress/tunnel/start',
  ingressTunnelStop: '/api/ingress/tunnel/stop',
  ingressCustom: '/api/ingress/custom',
  ingressLocal: '/api/ingress/local',
  ingressTest: '/api/ingress/test',
  logs: '/api/logs',
  commands: '/api/commands',
  servers: '/api/servers',
  importServers: '/api/servers/import',
  serverById: (id) => `/api/servers/${encodeURIComponent(id)}`,
  refreshServer: (id) => `/api/servers/${encodeURIComponent(id)}/refresh`,
  serverOAuthStart: (id) => `/api/servers/${encodeURIComponent(id)}/oauth/start`,
  serverOAuthRevoke: (id) => `/api/servers/${encodeURIComponent(id)}/oauth/revoke`,
  endpoints: '/api/endpoints',
  endpointById: (id) => `/api/endpoints/${encodeURIComponent(id)}`,
  tools: '/api/tools',
  callTool: '/api/tools/call',
  translateTools: '/api/tools/translate',
  evaluatePolicy: '/api/policy/evaluate',
  policyStats: '/api/policy/stats',
  apiKeys: '/api/api-keys',
  apiKeyById: (id) => `/api/api-keys/${encodeURIComponent(id)}`,
  oauthGrants: '/api/oauth/grants',
  oauthGrantById: (id) => `/api/oauth/grants/${encodeURIComponent(id)}`,
  oauthPending: '/api/oauth/pending',
  oauthResolvePending: (id) => `/api/oauth/pending/${encodeURIComponent(id)}`,
  openApiSpec: '/api/v1/openapi.json',
  ws: '/ws'
}

export interface CenterApiOptions {
  /** MCP Center 后端地址或代理前缀，默认同源相对路径。 */
  baseUrl?: string
  /** 静态或动态注入自定义请求头。 */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>)
  /** 每次请求前动态注入自定义请求头（例如宿主系统的鉴权头）。 */
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>
  /** 收到 401 未授权响应时的回调，供宿主系统刷新登录态。 */
  onUnauthorized?: () => void
  /** 自定义 fetch 实现，便于测试或特殊运行时替换。 */
  fetch?: typeof fetch
  /** 覆盖部分或全部接口路径（默认使用 DEFAULT_API_ENDPOINTS）。 */
  endpoints?: Partial<CenterApiEndpoints>
  /** 统一路径重写钩子（在拼接 baseUrl 之前执行）。 */
  resolvePath?: (path: string) => string
}

export interface ToolCallInput {
  server?: string
  endpoint?: string
  tool: string
  arguments: Record<string, unknown>
}

export interface PolicyEvaluateInput {
  serverId?: string
  tool: string
  arguments?: Record<string, unknown>
  operation?: string
  command?: string
  targetPath?: string
  cwd?: string
}

export interface ConsoleApiKeyCreateInput {
  name: string
  scopes: ApiKeyScope[]
  endpoints?: string[]
  tools?: ServerToolFilter
  expiresAt?: string
}

export interface ConsoleApiKeyUpdateInput {
  name?: string
  scopes?: ApiKeyScope[]
  endpoints?: string[] | null
  tools?: ServerToolFilter | null
  expiresAt?: string | null
  enabled?: boolean
}

export interface SaveConfigResponse {
  ok: boolean
  config: ConsoleAppConfig
  restartRequired: boolean
}

export interface CenterOkResponse {
  ok?: boolean
  [key: string]: unknown
}

export interface McpProbeInput {
  /** `local` 测试本机 `/mcp/<id>`，`relay`（默认）测试当前公网或中继 MCP 地址。 */
  mode?: 'local' | 'relay'
  /** 可选出口 ID（不传则使用默认出口）。 */
  endpointId?: string
}

export interface McpProbeResult {
  ok: boolean
  url: string
  status?: number
  durationMs: number
  toolCount?: number
  error?: string
}

/** 控制台全部 HTTP 操作接口。 */
export interface CenterApi {
  readonly baseUrl: string
  readonly endpoints: CenterApiEndpoints
  request: <T>(path: string, init?: RequestInit) => Promise<T>
  getState: () => Promise<ConsoleStatePayload>
  getApprovals: () => Promise<{ pending: ApprovalRequest[]; history: ApprovalRequest[] }>
  saveConfig: (patch: Partial<ConsoleAppConfig>) => Promise<SaveConfigResponse>
  resolveApproval: (id: string, decision: 'allow' | 'deny', grantRoot?: ApprovalGrantRoot) => Promise<CenterOkResponse>
  relayAction: (action: 'connect' | 'disconnect' | 'reconnect') => Promise<CenterOkResponse>
  rotateChannel: () => Promise<{ ok: boolean; channel: string }>
  localRelayAction: (action: 'start' | 'stop') => Promise<{ ok: boolean; localRelay: { lastError?: string } }>
  startAuthLogin: () => Promise<{ ok: boolean; authLogin?: IngressStatus['authLogin'] }>
  startTunnel: (hostname?: string, kind?: 'quick' | 'named') => Promise<CenterOkResponse>
  stopTunnel: () => Promise<CenterOkResponse>
  saveCustomIngress: (
    origin: string,
    useAsRelay: boolean
  ) => Promise<{ ok: boolean; origin: string; config: ConsoleAppConfig }>
  clearIngress: () => Promise<{ ok: boolean; config: ConsoleAppConfig }>
  testMcpEndpoint: (input?: McpProbeInput) => Promise<McpProbeResult>
  clearLogs: () => Promise<CenterOkResponse>
  fetchCommands: (date?: string, limit?: number) => Promise<CommandHistoryPayload>
  getServers: () => Promise<{ servers: ConsoleServerEntry[] }>
  addServer: (input: Record<string, unknown>) => Promise<{ ok: boolean; server: ConsoleServerEntry }>
  importServers: (list: Record<string, unknown>[]) => Promise<{ ok: boolean; servers: ConsoleServerEntry[] }>
  updateServer: (id: string, patch: Record<string, unknown>) => Promise<CenterOkResponse>
  removeServer: (id: string) => Promise<CenterOkResponse>
  refreshServer: (id: string) => Promise<CenterOkResponse>
  startServerOAuth: (id: string) => Promise<{ ok: boolean; authUrl?: string; status?: string }>
  revokeServerOAuth: (id: string) => Promise<CenterOkResponse>
  addEndpoint: (input: Record<string, unknown>) => Promise<CenterOkResponse>
  updateEndpoint: (id: string, patch: Record<string, unknown>) => Promise<CenterOkResponse>
  removeEndpoint: (id: string) => Promise<CenterOkResponse>
  endpointTools: (endpointId: string) => Promise<EndpointToolsPayload>
  callTool: (input: ToolCallInput, requestOptions?: { signal?: AbortSignal }) => Promise<ToolCallResponse>
  translateTools: (
    input: ToolTranslateInput,
    requestOptions?: { signal?: AbortSignal }
  ) => Promise<ToolTranslateResponse>
  evaluatePolicy: (input: PolicyEvaluateInput) => Promise<PolicyExplain>
  policyStats: () => Promise<{ window: number; rules: PolicyStat[] }>
  listApiKeys: () => Promise<{ apiKeys: ApiKeyPublic[] }>
  createApiKey: (input: ConsoleApiKeyCreateInput) => Promise<{ ok: boolean; key: ApiKeyPublic; token: string }>
  updateApiKey: (id: string, patch: ConsoleApiKeyUpdateInput) => Promise<{ ok: boolean; key: ApiKeyPublic }>
  removeApiKey: (id: string) => Promise<{ ok: boolean; key: ApiKeyPublic }>
  listOAuthGrants: () => Promise<{ grants: OAuthGrantPublic[] }>
  updateOAuthGrant: (
    id: string,
    patch: { scopes?: ApiKeyScope[]; endpoints?: string[] | null; tools?: ServerToolFilter | null }
  ) => Promise<{ ok: boolean; grant: OAuthGrantPublic }>
  revokeOAuthGrant: (id: string) => Promise<CenterOkResponse>
  listPendingOAuth: () => Promise<{ pending: PendingOAuthAuthorization[] }>
  resolvePendingOAuth: (
    id: string,
    decision: 'approve' | 'deny',
    options?: { endpoints?: string[]; scopes?: ApiKeyScope[]; tools?: ServerToolFilter }
  ) => Promise<CenterOkResponse>
  getOpenApiSpec: <T = Record<string, unknown>>() => Promise<T>
}

export type CenterRealtimeEvent =
  | { type: 'snapshot'; data: ConsoleStatePayload }
  | { type: 'log'; data: LogEntry }
  | { type: 'approval'; data: ApprovalRequest }
  | { type: 'approval-resolved'; data: ApprovalRequest }
  | { type: 'config'; data: ConsoleAppConfig }
  | { type: 'catalog' }
  | { type: 'status'; data?: ConsoleStatePayload['status'] }

/** 实时事件通道契约，默认实现为 WebSocket，也可替换为 SSE / Socket.IO / 自定义事件总线。 */
export interface CenterRealtimeClient {
  connect: () => void
  disconnect: () => void
  onMessage: (listener: (event: CenterRealtimeEvent) => void) => () => void
  onStatusChange?: (listener: (connected: boolean) => void) => () => void
}

/** 外部开放 API（/api/v1/*）客户端配置。 */
export interface OpenApiClientOptions {
  /** MCP Center 服务地址或代理前缀。 */
  baseUrl?: string
  /** Bearer API Key，支持静态字符串或异步动态获取函数。 */
  apiKey?: string | (() => string | Promise<string>)
  /** 附加自定义请求头。 */
  getHeaders?: () => Record<string, string> | Promise<Record<string, string>>
  /** 收到 401 未授权响应时的回调。 */
  onUnauthorized?: () => void
  /** 自定义 fetch 实现。 */
  fetch?: typeof fetch
  /** 开放接口路径前缀（默认 /api/v1）。 */
  prefix?: string
}

export interface OpenApiEnvelope<T> {
  ok: true
  data: T
}

export interface OpenApiClient {
  readonly baseUrl: string
  readonly prefix: string
  health: () => Promise<{ status: string; version: string; uptimeMs?: number; [key: string]: unknown }>
  listServers: () => Promise<{ servers: ServerState[] }>
  listEndpoints: () => Promise<{ endpoints: EndpointSummary[] }>
  listTools: (endpointId?: string) => Promise<{ endpoint?: unknown; tools: ConsoleCatalogTool[] }>
  callTool: (input: ToolCallInput, requestOptions?: { signal?: AbortSignal }) => Promise<ToolCallResponse>
  getOpenApiSpec: <T = Record<string, unknown>>() => Promise<T>
  eventsUrl: () => string
}
