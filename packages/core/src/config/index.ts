import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CONFIG_VERSION,
  SUPPORTED_LOCALE_CODES,
  configPath,
  defaultEndpoints,
  legacyConfigPath,
  normalizeApiKeys,
  normalizeEndpoints,
  normalizePublicOrigin,
  type AppConfig,
  type IngressConfig,
  type IngressMode,
  type LocalePreference,
  type ServerEntry,
  type ThemeMode
} from '@iss-ai/mcp-center-shared'
import type { PluginHost } from '@iss-ai/mcp-center-plugin-sdk'
import { defaultServers, normalizeServers, type BuiltinSourceDescriptor } from '../registry/normalize.js'

export { centerHome, configPath, normalizePublicOrigin } from '@iss-ai/mcp-center-shared'

/**
 * 配置层的两个外部依赖：插件宿主与内置源声明。
 *
 * core 不认识任何具体插件或工具集，所以默认值必须由应用层注进来；
 * 内置源列表同时决定「首次启动生成哪几条 builtin 注册项」与「v3 的 local 迁移到哪」。
 */
export interface ConfigContext {
  host: PluginHost
  builtins: BuiltinSourceDescriptor[]
}

/** v3 之前唯一的内置执行器 id，迁移时按它识别。 */
const LEGACY_BUILTIN_ID = 'local'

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
    servers: defaultServers(now, ctx.builtins),
    endpoints: defaultEndpoints(now),
    ingress: { mode: 'local', publicOrigin: '' },
    apiKeys: [],
    plugins: ctx.host.defaults({ workspace }),
    createdAt: now,
    updatedAt: now
  }
}

/**
 * v3 把内置能力全部装在一条 `local` 注册项里。v4 按工具集拆成多个源，
 * 所以升级时把那条 local 换成当前装配的每个内置源，并继承它的开关与超时。
 */
function migrateLegacyBuiltin(servers: ServerEntry[], builtins: BuiltinSourceDescriptor[], now: string): ServerEntry[] {
  const legacy = servers.find((entry) => entry.transport === 'builtin' && entry.id === LEGACY_BUILTIN_ID)
  if (!legacy) return servers

  const kept = servers.filter((entry) => entry !== legacy)
  const added = builtins
    .filter((source) => !kept.some((entry) => entry.id === source.id))
    .map((source) => ({
      ...defaultServers(now, [source])[0],
      enabled: legacy.enabled,
      expose: legacy.expose,
      ...(legacy.timeoutMs !== undefined ? { timeoutMs: legacy.timeoutMs } : {})
    }))
  return [...added, ...kept]
}

export function normalizeConfig(input: unknown, fallback: AppConfig, ctx: ConfigContext): AppConfig {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<AppConfig>
  const workspace = normalizeWorkspace(raw.workspace, fallback.workspace)

  // v1 的 `policy` 字段与旧版控制台的 patch 都迁到 plugins 映射里。
  const rawPlugins: Record<string, unknown> = { ...(raw.plugins ?? {}) }
  const legacyPolicy = (raw as { policy?: unknown }).policy
  if (legacyPolicy !== undefined) rawPlugins['policy-guard'] = legacyPolicy
  const plugins = ctx.host.normalize(rawPlugins, fallback.plugins, {
    workspace,
    previousWorkspace: fallback.workspace
  })

  // v2 及更早没有 servers：补上内置源，行为与升级前一致。
  const servers = migrateLegacyBuiltin(
    normalizeServers(raw.servers, fallback.servers),
    ctx.builtins,
    new Date().toISOString()
  )

  // v3 没有 endpoints：用默认的全量出口，对外表现与升级前完全一致。
  const endpoints = normalizeEndpoints(
    raw.endpoints,
    fallback.endpoints.length > 0 ? fallback.endpoints : defaultEndpoints()
  )

  // An older build wrote the quick tunnel URL into relayUrl. That address dies
  // with the tunnel, so keep it as the public entrance instead of the dial-out
  // target, and point the center back at the local relay.
  let relayUrl = normalizeRelayUrl(raw.relayUrl, fallback.relayUrl)
  let ingress = normalizeIngress(raw.ingress ?? fallback.ingress, fallback.ingress)
  if (!raw.ingress && /\.trycloudflare\.com$/i.test(relayUrl)) {
    ingress = { mode: 'cloudflare-quick', publicOrigin: relayUrl }
    relayUrl = fallback.relayUrl
  }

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
    servers,
    endpoints,
    ingress,
    apiKeys: normalizeApiKeys(raw.apiKeys ?? fallback.apiKeys),
    plugins,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt.trim() ? raw.createdAt : fallback.createdAt,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.trim() ? raw.updatedAt : new Date().toISOString()
  }
}

export function loadConfig(ctx: ConfigContext): AppConfig {
  const file = configPath()
  const fallback = defaultConfig(ctx)

  if (!fs.existsSync(file)) {
    // 从 mcp-center 改名过来：老配置能读就读，读通后立刻写到新目录。
    const legacy = legacyConfigPath()
    if (fs.existsSync(legacy)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(legacy, 'utf8')) as unknown
        const migrated = normalizeConfig(parsed, fallback, ctx)
        saveConfig(migrated)
        console.error(`[mcp-center] 已从旧版配置迁移：${legacy} -> ${file}`)
        return migrated
      } catch {
        // 老配置坏了就走默认值，下面会写一份新的。
      }
    }
    saveConfig(fallback)
    return fallback
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    return normalizeConfig(parsed, fallback, ctx)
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

export function saveConfig(config: AppConfig): void {
  const file = configPath()
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, file)
}
