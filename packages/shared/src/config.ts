import type { ApiKeyRecord } from './api-key.js'
import type { EndpointAuthConfig } from './auth.js'
import type { Endpoint } from './endpoint.js'
import type { ServerEntry } from './registry.js'

/** 当前配置文件架构版本。 */
export const CONFIG_VERSION = 4

/**
 * 公网入口地址归一化：接受裸域名（`mcp.example.com:8443`）并按 https 处理，
 * 去掉末尾斜杠与 `/mcp` 后缀，只保留 origin。
 */
export function normalizePublicOrigin(value: unknown, fallback = ''): string {
  if (typeof value !== 'string' || !value.trim()) return fallback
  let trimmed = value
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/mcp$/, '')
  if (!/^https?:\/\//i.test(trimmed)) trimmed = `https://${trimmed}`
  try {
    const url = new URL(trimmed)
    if (!url.hostname) return fallback
    return url.origin
  } catch {
    return fallback
  }
}

/** 外部 MCP 客户端如何访问 mcp-center。本机中继与隧道都算入口。 */
export type IngressMode = 'local' | 'cloudflare-quick' | 'cloudflare-named' | 'custom'

export interface IngressConfig {
  mode: IngressMode
  /** Public origin used by remote clients, e.g. https://xxx.trycloudflare.com */
  publicOrigin: string
  /** Named tunnel hostname, kept so the same fixed domain is reused next time. */
  hostname?: string
  /** Named tunnel name in Cloudflare (default mcp-center). */
  tunnelName?: string
  /** Cloudflare tunnel id backing a named tunnel. */
  tunnelId?: string
  /** Transport that worked last time; reused to skip a doomed QUIC attempt. */
  protocol?: 'quic' | 'http2'
  /** When this entrance was last created or confirmed reachable. */
  updatedAt?: string
}

/** 界面主题模式：跟随系统、浅色、深色。 */
export type ThemeMode = 'auto' | 'light' | 'dark'

/** 控制台支持的 16 种语言代码。 */
export const SUPPORTED_LOCALE_CODES = [
  'zh-CN',
  'en',
  'ko',
  'ja',
  'fr',
  'ru',
  'de',
  'id',
  'tl',
  'sq',
  'tr',
  'my',
  'th',
  'vi',
  'pl',
  'pt'
] as const

export type LocaleCode = (typeof SUPPORTED_LOCALE_CODES)[number]

/** 语言偏好：`auto` 表示自动检测浏览器/系统语言。 */
export type LocalePreference = 'auto' | LocaleCode

/** 临时文件存储（上传 + 产物）配置。 */
export interface TempStorageConfig {
  /** 是否启用统一临时文件目录与签名下载。 */
  enabled: boolean
  /** 自定义存储根目录；留空时默认使用 `~/.mcp-center/temp`。 */
  dir: string
  /** 上传文件过期时间（ms），默认 1 小时。 */
  uploadTtlMs: number
  /** 生成产物过期时间（ms），默认 24 小时。 */
  artifactTtlMs: number
  /** 定时清理周期（ms），默认 15 分钟。 */
  cleanupIntervalMs: number
  /** 单个上传文件最大字节数，默认 20 MB。 */
  maxUploadBytes: number
  /** 临时目录总容量上限（字节），超出时淘汰最旧文件，默认 1 GB。 */
  maxTotalBytes: number
}

export const DEFAULT_TEMP_STORAGE_CONFIG: TempStorageConfig = {
  enabled: true,
  dir: '',
  uploadTtlMs: 3_600_000,
  artifactTtlMs: 86_400_000,
  cleanupIntervalMs: 900_000,
  maxUploadBytes: 20 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024
}

export interface TempStorageBucketStats {
  count: number
  bytes: number
}

export interface TempStorageStats {
  enabled: boolean
  dir: string
  uploads: TempStorageBucketStats
  artifacts: TempStorageBucketStats
  totalCount: number
  totalBytes: number
  maxUploadBytes: number
  maxTotalBytes: number
  uploadTtlMs: number
  artifactTtlMs: number
  cleanupIntervalMs: number
  lastCleanupAt?: string
}

export interface AppConfig {
  version: number
  /** Root directory exposed to the builtin local provider by default. */
  workspace: string
  /** Local control console port, bound to 127.0.0.1. */
  uiPort: number
  /** Relay address the center dials out to, e.g. http://127.0.0.1:8787 */
  relayUrl: string
  /** Secret room/channel name; also acts as the bearer credential for the relay. */
  channel: string
  /** Connect to the relay as soon as the center starts. */
  autoConnect: boolean
  /** Play a chime in the console when a new approval request arrives. */
  approvalSound: boolean
  /** Console language preference; `auto` detects from system/browser. */
  locale: LocalePreference
  /** Console theme preference; `auto` follows system dark/light mode. */
  theme: ThemeMode
  approvalTimeoutMs: number
  shellTimeoutMs: number
  /** MCP 上游默认连接与调用超时（ms），未单独配置的 MCP 沿用此值，默认 120s。 */
  mcpTimeoutMs: number
  /** MCP 后台探测（resources/prompts）超时（ms），默认 10s。 */
  mcpProbeTimeoutMs: number
  /** 中继转发单次请求超时（ms），默认 150s。 */
  relayTimeoutMs: number
  maxOutputChars: number
  /** 统一临时文件目录（上传与生成产物）及过期清理策略。 */
  tempStorage?: TempStorageConfig
  /** 已注册的源；`builtin` 由本机工具集提供，其余为 stdio / http / sse。 */
  servers: ServerEntry[]
  /** 用户手动移除的内置 MCP id，避免后续启动时自动补回。 */
  removedBuiltins?: string[]
  /** 对外出口：每个出口是一份「哪些源的哪些工具」的视图。 */
  endpoints: Endpoint[]
  /** Public entrance in front of the relay (tunnel, frp, reverse proxy...). */
  ingress: IngressConfig
  /** 全局默认 HTTP/REST 出口认证策略；未单独覆盖的 MCP 与分组自动继承此配置。 */
  defaultExitAuth?: EndpointAuthConfig
  /** 对外集成 `/api/v1/*` 的 API Key 列表（仅存哈希，不存明文）。 */
  apiKeys: ApiKeyRecord[]
  /** 已注册插件的配置，按插件名存放；核心不解释具体字段。 */
  plugins: Record<string, unknown>
  createdAt: string
  updatedAt: string
}
