import type { ApiKeyRecord } from './api-key.js'
import type { Endpoint } from './endpoint.js'
import type { ServerEntry } from './registry.js'

/**
 * v1: 顶层 `policy`
 * v2: 插件配置迁到 `plugins` 映射
 * v3: 增加 `servers` 上游注册表；mcp-center 从「单个执行端」变成「注册发现网关」
 * v4: 增加 `endpoints` 出口；内置执行器从单个 `local` 拆成按工具集命名的多个源，
 *     对外从「一个全量出口」变成「N 个源 × M 个出口」
 */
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
  /** 已注册的源；`builtin` 由本机工具集提供，其余为 stdio / http / sse。 */
  servers: ServerEntry[]
  /** 对外出口：每个出口是一份「哪些源的哪些工具」的视图。 */
  endpoints: Endpoint[]
  /** Public entrance in front of the relay (tunnel, frp, reverse proxy...). */
  ingress: IngressConfig
  /** 对外集成 `/api/v1/*` 的 API Key 列表（仅存哈希，不存明文）。 */
  apiKeys: ApiKeyRecord[]
  /** 已注册插件的配置，按插件名存放；核心不解释具体字段。 */
  plugins: Record<string, unknown>
  createdAt: string
  updatedAt: string
}
