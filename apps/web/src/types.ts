import type {
  AppConfig as SharedAppConfig,
  ApprovalRequest,
  ApprovalStatus,
  CatalogTool as SharedCatalogTool,
  Decision as PolicyDecision,
  Endpoint,
  EndpointKind,
  EndpointNaming,
  EndpointSummary,
  EndpointTransport,
  ExposureSummary,
  IngressConfig,
  IngressMode,
  IngressState,
  IngressStatus,
  LocalRelayStatus,
  LocaleCode,
  LocalePreference,
  LogEntry,
  LogLevel,
  Operation as PolicyOperation,
  PluginInfo,
  RelayStatus,
  RuntimeStatus,
  ServerEntry as SharedServerEntry,
  ServerState,
  ServerToolFilter,
  ServerTransport,
  StatePayload as SharedStatePayload,
  ThemeMode
} from '@iss-ai/mcp-center-shared'

export type {
  ApprovalRequest,
  ApprovalStatus,
  Endpoint,
  EndpointKind,
  EndpointNaming,
  EndpointSummary,
  EndpointTransport,
  ExposureSummary,
  IngressConfig,
  IngressMode,
  IngressState,
  IngressStatus,
  LocalRelayStatus,
  LocaleCode,
  LocalePreference,
  LogEntry,
  LogLevel,
  PluginInfo,
  PolicyDecision,
  PolicyOperation,
  RelayStatus,
  RuntimeStatus,
  ServerState,
  ServerToolFilter,
  ServerTransport,
  ThemeMode
}

/** 内置执行器才能补上的判定字段；`tool` 任何来源都有，不在此列。 */
export type GuardField = 'operation' | 'command' | 'path'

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

export type AppConfig = Omit<SharedAppConfig, 'servers' | 'endpoints'> & {
  servers?: ServerEntry[]
  endpoints?: Endpoint[]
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

/** 注册项：`/api/servers` 返回的条目，附带运行态与自带出口。 */
export interface ServerEntry extends SharedServerEntry {
  state?: ServerState
  /** 这个 MCP 自带的出口：地址、是否可用、工具数。 */
  endpoint?: { path: string; enabled: boolean; toolCount: number }
  /** 这个 MCP 暴露的工具名（裸名，不带 serverId__）。 */
  toolNames?: string[]
  /** 这个 MCP 声明的能力面：工具带参数结构，资源与提示词只读展示。 */
  capabilities?: ServerCapabilities
}

export type CatalogTool = Omit<SharedCatalogTool, 'inputSchema'> & {
  inputSchema?: Record<string, unknown>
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

export type StatePayload = Omit<SharedStatePayload, 'config' | 'catalog'> & {
  config: AppConfig
  catalog: CatalogTool[]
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
