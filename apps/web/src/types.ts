/** 内置执行器才能补上的判定字段；`tool` 任何来源都有，不在此列。 */
export type GuardField = 'operation' | 'command' | 'path'

export type PolicyDecision = 'allow' | 'ask' | 'deny'
export type PolicyOperation = 'read' | 'write' | 'delete' | 'execute'
export type PathScope = 'inside' | 'outside' | 'readonly'

/** 一条规则的匹配条件，全部为 AND；字段留空表示不限制。 */
export interface PolicyMatch {
  mcp?: string[]
  tool?: string[]
  operation?: PolicyOperation[]
  command?: string
  path?: PathScope
}

export interface PolicyRule {
  id: string
  note?: string
  enabled?: boolean
  match: PolicyMatch
  decision: PolicyDecision
}

export interface PathRoot {
  path: string
  mode: 'rw' | 'ro'
}

export interface PolicyConfig {
  version: 2
  enabled: boolean
  defaultDecision: PolicyDecision
  rules: PolicyRule[]
  roots: PathRoot[]
  outsideRoots: PolicyDecision
  enforceReadOnlyRoots: boolean
}

/** 试算的判定步骤，与服务端 `pipeline.explain` 对齐。 */
export interface PolicyExplainStep {
  label: string
  decision: PolicyDecision
  detail?: string
  ruleId?: string
}

export interface PolicyExplain {
  decision: PolicyDecision
  reason: string
  ruleId?: string
  steps: PolicyExplainStep[]
  operation?: PolicyOperation | null
  target?: { server: string | null; tool: string; qualified: string }
}

export interface PolicyStat {
  ruleId: string
  count: number
  decision: PolicyDecision
  lastAt: string
  lastTool: string
  lastServer?: string
}

export type IngressMode = 'local' | 'cloudflare-quick' | 'cloudflare-named' | 'custom'

export interface IngressConfig {
  mode: IngressMode
  publicOrigin: string
  hostname?: string
  tunnelName?: string
  tunnelId?: string
  protocol?: 'quic' | 'http2'
  updatedAt?: string
}

export type ThemeMode = 'auto' | 'light' | 'dark'

export type LocaleCode =
  'zh-CN' | 'en' | 'ko' | 'ja' | 'fr' | 'ru' | 'de' | 'id' | 'tl' | 'sq' | 'tr' | 'my' | 'th' | 'vi' | 'pl' | 'pt'

export type LocalePreference = 'auto' | LocaleCode

export interface AppConfig {
  version: number
  workspace: string
  uiPort: number
  relayUrl: string
  channel: string
  autoConnect: boolean
  approvalSound?: boolean
  locale?: LocalePreference
  theme?: ThemeMode
  approvalTimeoutMs: number
  shellTimeoutMs: number
  mcpTimeoutMs: number
  mcpProbeTimeoutMs: number
  relayTimeoutMs: number
  maxOutputChars: number
  ingress: IngressConfig
  servers?: ServerEntry[]
  endpoints?: Endpoint[]
  /** 已注册插件的配置，按插件名存放。 */
  plugins: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export interface DesktopSettingsState {
  minimizeToTray: boolean
  launchAtLogin: boolean
  approvalPopup: boolean
  supportsLaunchAtLogin: boolean
}

export interface DesktopSettingsPatch {
  minimizeToTray?: boolean
  launchAtLogin?: boolean
  approvalPopup?: boolean
}

export interface DesktopBridge {
  isElectron: true
  platform: string
  getInfo: () => Promise<{ version: string; platform: string; serverUrl: string }>
  getPrefs?: () => Promise<DesktopSettingsState>
  setPrefs?: (patch: DesktopSettingsPatch) => Promise<DesktopSettingsState>
  openExternal: (url: string) => Promise<void>
  pickDirectory?: (defaultPath?: string) => Promise<string | null>
  openApprovals?: () => Promise<void>
  dismissApprovalPopup?: () => Promise<void>
  resizeApprovalPopup?: (height: number) => Promise<void>
}

export function getDesktopBridge(): DesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { mcpCenterDesktop?: DesktopBridge }).mcpCenterDesktop
}

export type LogLevel = 'info' | 'warn' | 'error' | 'audit'

export interface LogEntry {
  id: string
  time: string
  level: LogLevel
  tool: string
  operation: PolicyOperation
  decision?: PolicyDecision
  approved?: boolean
  command?: string
  target?: string
  arguments?: Record<string, unknown>
  result?: string
  message: string
  durationMs?: number
  approvalId?: string
}

export interface CommandRecord {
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
  commands: CommandRecord[]
}

export type ApprovalStatus = 'pending' | 'allowed' | 'denied' | 'expired'

export interface ApprovalRequest {
  id: string
  createdAt: string
  expiresAt: string
  status: ApprovalStatus
  tool: string
  operation: PolicyOperation
  cwd: string
  command?: string
  targetPath?: string
  arguments?: Record<string, unknown>
  reason: string
  ruleId?: string
}

export interface PluginInfo {
  name: string
  description: string
  version: string
  enabled: boolean
  /** 插件自己生成的摘要，核心不解释具体含义。 */
  summary?: string
}

export interface RelayStatus {
  state: 'disconnected' | 'connecting' | 'connected' | 'error'
  relayUrl: string
  channel: string
  mcpUrl: string
  connectedAt?: string
  lastError?: string
  reconnects: number
}

export interface LocalRelayStatus {
  url: string
  port: number
  local: boolean
  running: boolean
  managed: boolean
  pid?: number
  lastError?: string
}

export type IngressState = 'off' | 'starting' | 'running' | 'stale' | 'error'

export interface IngressStatus {
  mode: IngressMode
  state: IngressState
  publicOrigin: string
  mcpUrl: string
  managed: boolean
  startedAt?: string
  lastError?: string
  binary?: string
  version?: string
  binaryManaged?: boolean
  protocol?: 'quic' | 'http2'
  kind?: 'quick' | 'named' | 'custom'
  hostname?: string
  tunnelName?: string
  verifiedAt?: string
  verifying?: boolean
  canRenew?: boolean
  authReady?: boolean
  /** 控制台内发起的 Cloudflare 授权会话 */
  authLogin?: {
    state: 'idle' | 'pending' | 'done' | 'failed'
    url?: string
    startedAt?: string
    finishedAt?: string
    error?: string
  }
}

/** 暴露面摘要：公网可达时，这些工具就等于半公开能力。 */
export interface ExposureSummary {
  public: boolean
  origin: string
  toolCount: number
  highRiskTools: string[]
}

export interface RuntimeStatus {
  version: string
  startedAt: string
  workspace: string
  uiPort: number
  localApi: string
  configPath: string
  toolCount: number
  serverCount: number
  readyServers: number
  pendingApprovals: number
  relay: RelayStatus
  localRelay: LocalRelayStatus
  ingress: IngressStatus
  exposure: ExposureSummary
}

export type ServerTransport = 'builtin' | 'stdio' | 'http' | 'sse'

export interface ServerToolFilter {
  allow?: string[]
  deny?: string[]
}

/** 注册项：`/api/servers` 返回的条目，附带运行态与自带出口。 */
export interface ServerEntry {
  id: string
  name: string
  description?: string
  transport: ServerTransport
  enabled: boolean
  expose: boolean
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  tools?: ServerToolFilter
  tags?: string[]
  timeoutMs?: number
  createdAt: string
  updatedAt: string
  state?: ServerState
  /** 这个 MCP 自带的出口：地址、是否可用、工具数。 */
  endpoint?: { path: string; enabled: boolean; toolCount: number }
  /** 这个 MCP 暴露的工具名（裸名，不带 serverId__）。 */
  toolNames?: string[]
  /** 这个 MCP 声明的能力面：工具带参数结构，资源与提示词只读展示。 */
  capabilities?: ServerCapabilities
}

export interface ServerToolDetail {
  name: string
  description: string
  inputSchema: Record<string, unknown>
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
  /** 该来源在判定上下文里能补上的字段；外部来源为空数组。 */
  guard: GuardField[]
}

export interface ServerState {
  id: string
  status: 'idle' | 'connecting' | 'ready' | 'error' | 'disabled'
  toolCount: number
  lastError?: string
  lastConnectedAt?: string
  lastRefreshAt?: string
  latencyMs?: number
}

export interface CatalogTool {
  serverId: string
  serverName: string
  tool: string
  qualified: string
  description: string
  inputSchema?: Record<string, unknown>
  tags?: string[]
}

/** `POST /api/tools/call` 的返回：`result` 是原样的 MCP CallToolResult。 */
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

/** 出口视角的工具清单（`GET /api/tools?endpoint=`）。 */
export interface EndpointToolsPayload {
  endpoint: { id: string; name: string; kind: 'mcp' | 'group'; naming: EndpointNaming } | null
  tools: CatalogTool[]
}

export type EndpointTransport = 'stdio' | 'http' | 'relay'
export type EndpointNaming = 'auto' | 'qualified' | 'flat'

/** 分组：一份「哪些 MCP 的哪些工具」的视图，挂在 stdio / http / relay 上对外提供。 */
export interface Endpoint {
  id: string
  name: string
  description?: string
  sources: string[] | '*'
  tools?: ServerToolFilter
  naming: EndpointNaming
  transports: EndpointTransport[]
  channel?: string
  enabled: boolean
  createdAt: string
  updatedAt: string
}

/** 出口的运行时摘要：分组与 MCP 自带出口共用这个形状。 */
export interface EndpointSummary {
  /** `mcp` 是 MCP 自带的出口，`group` 是用户建的分组。 */
  kind: EndpointKind
  id: string
  name: string
  description?: string
  enabled: boolean
  sources: string[]
  /** `true` 表示包含全部 MCP（含将来新增的）。 */
  allSources: boolean
  naming: 'flat' | 'qualified'
  transports: EndpointTransport[]
  channel?: string
  toolCount: number
  path: string
}

export type EndpointKind = 'mcp' | 'group'

export interface StatePayload {
  config: AppConfig
  status: RuntimeStatus
  servers: ServerState[]
  endpoints: EndpointSummary[]
  catalog: CatalogTool[]
  plugins: PluginInfo[]
  approvals: ApprovalRequest[]
  logs: LogEntry[]
  tools: string[]
}

export type RuntimeEvent =
  | { type: 'snapshot'; data: StatePayload }
  | { type: 'log'; data: LogEntry }
  | { type: 'approval'; data: ApprovalRequest }
  | { type: 'approval-resolved'; data: ApprovalRequest }
  | { type: 'config'; data: AppConfig }
  | { type: 'status'; data?: StatePayload['status'] }

/** 按插件名取配置；字段结构由插件自己定义。 */
export function pluginConfig<T>(config: AppConfig | null | undefined, name: string): T | undefined {
  return config?.plugins[name] as T | undefined
}
