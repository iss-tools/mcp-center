import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CONFIG_VERSION,
  DEFAULT_TEMP_STORAGE_CONFIG,
  SUPPORTED_LOCALE_CODES,
  defaultEndpoints,
  normalizeApiKeys,
  normalizeEndpointAuth,
  normalizeEndpoints,
  normalizePublicOrigin,
  type AppConfig,
  type IngressConfig,
  type IngressMode,
  type LocalePreference,
  type TempStorageConfig,
  type ThemeMode
} from '@iss-ai/mcp-center-shared'
import { configPath } from '@iss-ai/mcp-center-shared/node'
import type { PluginHost } from '@iss-ai/mcp-center-plugin-sdk'
import {
  defaultServers,
  mergeNewBuiltins,
  normalizeServers,
  type BuiltinSourceDescriptor
} from '../registry/normalize.js'

export { normalizePublicOrigin } from '@iss-ai/mcp-center-shared'
export { centerHome, configPath } from '@iss-ai/mcp-center-shared/node'

/**
 * 配置层的两个外部依赖：插件宿主与内置源声明。
 *
 * core 不认识任何具体插件或工具集，所以默认值必须由应用层注进来；
 * 内置源列表决定首次启动生成哪几条 builtin 注册项。
 */
export interface ConfigContext {
  host: PluginHost
  builtins: BuiltinSourceDescriptor[]
}

export function generateChannel(): string {
  return crypto.randomBytes(18).toString('base64url')
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

function normalizeWorkspace(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !value.trim()) return fallback
  const expanded =
    value === '~' ? os.homedir() : value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value
  return path.resolve(expanded)
}

function normalizeChannel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return /^[A-Za-z0-9_-]{8,64}$/.test(trimmed) ? trimmed : fallback
}

function normalizeRelayUrl(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || !value.trim()) return fallback
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(trimmed)) return fallback
  return trimmed
}

const INGRESS_MODES: IngressMode[] = ['local', 'cloudflare-quick', 'cloudflare-named', 'custom']
const THEME_MODES: ThemeMode[] = ['auto', 'light', 'dark']
const LOCALE_SET = new Set<string>(SUPPORTED_LOCALE_CODES)

function normalizeLocale(value: unknown, fallback: LocalePreference): LocalePreference {
  if (value === 'auto') return 'auto'
  if (typeof value === 'string' && LOCALE_SET.has(value)) return value as LocalePreference
  return fallback
}

function normalizeTheme(value: unknown, fallback: ThemeMode): ThemeMode {
  if (typeof value === 'string' && THEME_MODES.includes(value as ThemeMode)) return value as ThemeMode
  return fallback
}

function normalizeTempStorage(value: unknown, fallback?: TempStorageConfig): TempStorageConfig {
  const base: TempStorageConfig = { ...DEFAULT_TEMP_STORAGE_CONFIG, ...(fallback ?? {}) }
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<TempStorageConfig>
  const dir = typeof raw.dir === 'string' ? raw.dir.trim() : base.dir
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    dir,
    uploadTtlMs: clampNumber(raw.uploadTtlMs, base.uploadTtlMs, 60_000, 30 * 86_400_000),
    artifactTtlMs: clampNumber(raw.artifactTtlMs, base.artifactTtlMs, 60_000, 30 * 86_400_000),
    cleanupIntervalMs: clampNumber(raw.cleanupIntervalMs, base.cleanupIntervalMs, 60_000, 86_400_000),
    maxUploadBytes: clampNumber(raw.maxUploadBytes, base.maxUploadBytes, 1024, 500 * 1024 * 1024),
    maxTotalBytes: clampNumber(raw.maxTotalBytes, base.maxTotalBytes, 1024 * 1024, 50 * 1024 * 1024 * 1024)
  }
}

/**
 * Keep the public entrance a single source of truth: the console and the CLI
 * both persist quick/named tunnel details here, so a restart can read them
 * back and verify instead of guessing.
 */
function normalizeIngress(value: unknown, fallback: IngressConfig): IngressConfig {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<IngressConfig>
  const mode = raw.mode && INGRESS_MODES.includes(raw.mode) ? raw.mode : fallback.mode
  const publicOrigin = mode === 'local' ? '' : normalizePublicOrigin(raw.publicOrigin, '')
  const next: IngressConfig = {
    mode: publicOrigin ? mode : mode === 'custom' ? 'custom' : 'local',
    publicOrigin
  }

  // Named tunnel identity outlives a stop/start cycle, so inherit it from the
  // previous config when the patch does not restate it.
  const text = (input: unknown, previous?: string): string | undefined => {
    if (typeof input === 'string' && input.trim()) return input.trim()
    return previous
  }
  next.hostname = text(raw.hostname, fallback.hostname)
  next.tunnelName = text(raw.tunnelName, fallback.tunnelName)
  next.tunnelId = text(raw.tunnelId, fallback.tunnelId)
  const protocol = raw.protocol === 'quic' || raw.protocol === 'http2' ? raw.protocol : fallback.protocol
  if (protocol) next.protocol = protocol
  next.updatedAt = text(raw.updatedAt, fallback.updatedAt)

  // Keep hostname/tunnelName on a `mode: 'local'` save: they are the identity
  // of "the named tunnel I used last time", reusable for the next request.
  if (!publicOrigin) delete next.updatedAt
  return next
}

/**
 * 推导首次启动的默认工作区：
 * - CLI 从项目目录启动时沿用 `process.cwd()`；
 * - 桌面端双击启动时 cwd 可能是系统根目录、macOS `.app` 包内部或 Windows `System32`，
 *   这类不适合作为工作区的路径自动回退到用户主目录。
 */
export function resolveDefaultWorkspace(cwd = process.cwd(), home = os.homedir()): string {
  const resolved = path.resolve(cwd)
  const normalized = resolved.replace(/\\/g, '/').toLowerCase()
  const isFsRoot = path.dirname(resolved) === resolved
  const isAppBundle = normalized.includes('.app/contents')
  const isWindowsSystem = /^[a-z]:\/windows(\/|$)/.test(normalized)
  if (isFsRoot || isAppBundle || isWindowsSystem) {
    return path.resolve(home)
  }
  return resolved
}

/**
 * 默认配置。插件默认值来自宿主，所以这里必须拿到一个 PluginHost 实例，
 * 而不是 import 某个具体插件——core 不认识任何插件。
 */
export function defaultConfig(ctx: ConfigContext, workspace = resolveDefaultWorkspace()): AppConfig {
  const now = new Date().toISOString()
  return {
    version: CONFIG_VERSION,
    workspace,
    uiPort: 8899,
    relayUrl: 'http://127.0.0.1:8787',
    channel: generateChannel(),
    autoConnect: true,
    approvalSound: true,
    locale: 'auto',
    theme: 'auto',
    approvalTimeoutMs: 120_000,
    shellTimeoutMs: 120_000,
    mcpTimeoutMs: 120_000,
    mcpProbeTimeoutMs: 10_000,
    relayTimeoutMs: 150_000,
    maxOutputChars: 30_000,
    tempStorage: { ...DEFAULT_TEMP_STORAGE_CONFIG },
    servers: defaultServers(now, ctx.builtins),
    endpoints: defaultEndpoints(now),
    ingress: { mode: 'local', publicOrigin: '' },
    apiKeys: [],
    plugins: ctx.host.defaults({ workspace }),
    createdAt: now,
    updatedAt: now
  }
}

function normalizeRemovedBuiltins(value: unknown, fallback?: string[]): string[] | undefined {
  const source = Array.isArray(value) ? value : fallback
  if (!Array.isArray(source)) return undefined
  const unique = Array.from(
    new Set(
      source
        .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
        .map((item) => item.trim().toLowerCase())
    )
  )
  return unique.length > 0 ? unique : undefined
}

export function normalizeConfig(input: unknown, fallback: AppConfig, ctx: ConfigContext): AppConfig {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<AppConfig>
  const workspace = normalizeWorkspace(raw.workspace, fallback.workspace)

  const plugins = ctx.host.normalize({ ...(raw.plugins ?? {}) }, fallback.plugins, {
    workspace,
    previousWorkspace: fallback.workspace
  })

  const servers = normalizeServers(raw.servers, fallback.servers)
  const removedBuiltins = normalizeRemovedBuiltins(raw.removedBuiltins, fallback.removedBuiltins)
  const endpoints = normalizeEndpoints(
    raw.endpoints,
    fallback.endpoints.length > 0 ? fallback.endpoints : defaultEndpoints()
  )
  const relayUrl = normalizeRelayUrl(raw.relayUrl, fallback.relayUrl)
  const ingress = normalizeIngress(raw.ingress ?? fallback.ingress, fallback.ingress)
  const defaultExitAuth = Object.prototype.hasOwnProperty.call(raw, 'defaultExitAuth')
    ? normalizeEndpointAuth(raw.defaultExitAuth, fallback.defaultExitAuth)
    : fallback.defaultExitAuth

  return {
    version: CONFIG_VERSION,
    workspace,
    uiPort: clampNumber(raw.uiPort, fallback.uiPort, 1024, 65_535),
    relayUrl,
    channel: normalizeChannel(raw.channel, fallback.channel),
    autoConnect: typeof raw.autoConnect === 'boolean' ? raw.autoConnect : fallback.autoConnect,
    approvalSound: typeof raw.approvalSound === 'boolean' ? raw.approvalSound : fallback.approvalSound,
    locale: normalizeLocale(raw.locale, fallback.locale),
    theme: normalizeTheme(raw.theme, fallback.theme),
    approvalTimeoutMs: clampNumber(raw.approvalTimeoutMs, fallback.approvalTimeoutMs, 5_000, 600_000),
    shellTimeoutMs: clampNumber(raw.shellTimeoutMs, fallback.shellTimeoutMs, 5_000, 600_000),
    mcpTimeoutMs: clampNumber(raw.mcpTimeoutMs, fallback.mcpTimeoutMs, 1_000, 600_000),
    mcpProbeTimeoutMs: clampNumber(raw.mcpProbeTimeoutMs, fallback.mcpProbeTimeoutMs, 1_000, 120_000),
    relayTimeoutMs: clampNumber(raw.relayTimeoutMs, fallback.relayTimeoutMs, 5_000, 600_000),
    maxOutputChars: clampNumber(raw.maxOutputChars, fallback.maxOutputChars, 2_000, 200_000),
    tempStorage: normalizeTempStorage(raw.tempStorage, fallback.tempStorage),
    servers,
    ...(removedBuiltins ? { removedBuiltins } : {}),
    endpoints,
    ingress,
    ...(defaultExitAuth ? { defaultExitAuth } : {}),
    apiKeys: normalizeApiKeys(raw.apiKeys ?? fallback.apiKeys),
    plugins,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt.trim() ? raw.createdAt : fallback.createdAt,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.trim() ? raw.updatedAt : new Date().toISOString()
  }
}

export interface ConfigStore {
  /** 读取持久化配置；返回 null 或 undefined 时将自动生成默认配置并初始化保存。 */
  load: (
    ctx: ConfigContext
  ) => AppConfig | Partial<AppConfig> | null | undefined | Promise<AppConfig | Partial<AppConfig> | null | undefined>
  /** 持久化最新配置（支持同步或异步写入数据库、远程存储或自定义文件）。 */
  save: (config: AppConfig) => void | Promise<void>
  /** 可选：展示在控制台状态里的存储路径或标识。 */
  location?: string
}

export function loadConfig(ctx: ConfigContext, customPath?: string): AppConfig {
  const file = customPath ? path.resolve(customPath) : configPath()
  const fallback = defaultConfig(ctx)

  if (!fs.existsSync(file)) {
    saveConfig(fallback, file)
    return fallback
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    const normalized = normalizeConfig(parsed, fallback, ctx)
    const merged = mergeNewBuiltins(normalized.servers, ctx.builtins, normalized.removedBuiltins)
    if (merged.added.length > 0) {
      const updated: AppConfig = {
        ...normalized,
        servers: merged.servers,
        updatedAt: new Date().toISOString()
      }
      saveConfig(updated, file)
      return updated
    }
    return normalized
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 不直接丢掉用户的配置：先留一份备份，避免下次保存时把原始内容永久覆盖。
    const backup = `${file}.broken-${Date.now()}`
    try {
      fs.renameSync(file, backup)
      console.error(`[mcp-center] 配置文件解析失败，已备份到 ${backup}，本次使用默认配置：${message}`)
    } catch (backupError) {
      console.error(`[mcp-center] 配置文件解析失败，且备份失败：${message}（${String(backupError)}）`)
    }
    return fallback
  }
}

export function saveConfig(config: AppConfig, customPath?: string): void {
  const file = customPath ? path.resolve(customPath) : configPath()
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

export function createFileConfigStore(customPath?: string): ConfigStore {
  const file = customPath ? path.resolve(customPath) : configPath()
  return {
    location: file,
    load: (ctx) => loadConfig(ctx, file),
    save: (config) => saveConfig(config, file)
  }
}
