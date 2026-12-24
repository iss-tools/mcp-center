import type { AppConfig, IngressMode } from './config.js'
import type { PrincipalSummary } from './auth.js'
import type { CatalogTool } from './catalog.js'
import type { EndpointSummary } from './endpoint.js'
import type { Decision, Operation } from './policy.js'
import type { ServerState } from './registry.js'

export type LogLevel = 'info' | 'warn' | 'error' | 'audit'

export interface LogEntry {
  id: string
  time: string
  level: LogLevel
  /** 工具名（网关视角是 `serverId__tool`，本机执行器是原始工具名）。 */
  tool: string
  operation: Operation
  /** 工具所属上游；本机执行器为 `local`。 */
  serverId?: string
  decision?: Decision
  /** 命中的策略规则 id，用于「哪条规则最近拦了什么」的统计。 */
  ruleId?: string
  approved?: boolean
  command?: string
  target?: string
  /** 脱敏截断后的工具调用入参。 */
  arguments?: Record<string, unknown>
  /** 工具执行返回摘要（截断后的纯文本/JSON）。 */
  result?: string
  message: string
  durationMs?: number
  approvalId?: string
  /** 调用方认证主体（API Key / OAuth 客户端 / 本机）。 */
  principal?: PrincipalSummary
}

export type ApprovalStatus = 'pending' | 'allowed' | 'denied' | 'expired'

export interface ApprovalRequest {
  id: string
  createdAt: string
  expiresAt: string
  status: ApprovalStatus
  tool: string
  operation: Operation
  serverId?: string
  cwd: string
  command?: string
  targetPath?: string
  /** 脱敏截断后的工具调用入参，供审批时核对具体内容。 */
  arguments?: Record<string, unknown>
  reason: string
  ruleId?: string
  clientSource?: 'local' | 'remote'
  sessionId?: string
  /** 调用方认证主体（API Key / OAuth 客户端 / 本机）。 */
  principal?: PrincipalSummary
}

export interface PluginInfo {
  name: string
  description: string
  version: string
  enabled: boolean
  /** 插件自己生成的摘要文案，核心不假设具体含义。 */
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
  /** Local relay origin, e.g. http://127.0.0.1:8787 */
  url: string
  port: number
  /** relayUrl points at this machine, so a local relay is the one in use. */
  local: boolean
  running: boolean
  /** Spawned and owned by the center (can be stopped from the console). */
  managed: boolean
  pid?: number
  lastError?: string
}

/**
 * `stale` means a public origin is still stored in the config but did not answer
 * when the center started. The URL is kept so the console can show what failed
 * and offer to re-request, instead of silently dropping the user's setting.
 */
export type IngressState = 'off' | 'starting' | 'running' | 'stale' | 'error'

export interface IngressStatus {
  mode: IngressMode
  state: IngressState
  /** Public origin, empty when the relay is only reachable from this machine. */
  publicOrigin: string
  /** Full public MCP endpoint, empty when no public origin is configured. */
  mcpUrl: string
  /** True when the center spawned cloudflared for this origin. */
  managed: boolean
  startedAt?: string
  lastError?: string
  /** Absolute path to the cloudflared binary in use. */
  binary?: string
  version?: string
  /** True when the binary was downloaded into ~/.mcp-center/bin. */
  binaryManaged?: boolean
  /** Transport actually used to reach the Cloudflare edge. */
  protocol?: 'quic' | 'http2'
  /** Entrance flavour, so the console can label quick/named/custom correctly. */
  kind?: 'quick' | 'named' | 'custom'
  /** Named tunnel hostname shown next to the public origin. */
  hostname?: string
  tunnelName?: string
  /** ISO time of the last successful health check of the stored origin. */
  verifiedAt?: string
  /** True while a persisted origin is being probed at startup. */
  verifying?: boolean
  /** True when the stored origin failed its startup check and can be re-requested. */
  canRenew?: boolean
  /** True when ~/.cloudflared/cert.pem exists, i.e. named tunnels can be created. */
  authReady?: boolean
  /** In-console Cloudflare authorization session (browser step stays manual). */
  authLogin?: {
    state: 'idle' | 'pending' | 'done' | 'failed'
    url?: string
    startedAt?: string
    finishedAt?: string
    error?: string
  }
}

export interface ShellJob {
  id: string
  pid?: number
  command: string
  cwd: string
  startedAt: string
  status: 'running' | 'done' | 'failed'
  exitCode?: number | null
  output: string
  /** Characters received before truncation, used for the truncation note. */
  outputChars?: number
  truncated: boolean
}

/**
 * 暴露面摘要：入口一旦能被本机以外访问，暴露出去的工具就等于半公开能力。
 * channel 是唯一凭证，所以这里同时告诉用户「密钥泄露的代价有多大」。
 */
export interface ExposureSummary {
  /** 当前是否存在公网可达入口（公网 origin 或远端中继）。 */
  public: boolean
  /** 公网入口地址；只在本机可用时为空。 */
  origin: string
  /** 对外暴露的工具总数。 */
  toolCount: number
  /** 其中能改文件 / 跑命令 / 提交的高危工具。 */
  highRiskTools: string[]
}

export interface RuntimeStatus {
  version: string
  startedAt: string
  workspace: string
  uiPort: number
  localApi: string
  configPath: string
  /** 网关当前暴露的工具数。 */
  toolCount: number
  /** 已注册上游数 / 其中启用数 / 就绪数。 */
  serverCount: number
  readyServers: number
  pendingApprovals: number
  relay: RelayStatus
  localRelay: LocalRelayStatus
  ingress: IngressStatus
  exposure: ExposureSummary
}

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
