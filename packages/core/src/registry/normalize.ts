import {
  SERVER_ID_PATTERN,
  TOOL_SEPARATOR,
  normalizeEndpointAuth,
  type ServerEntry,
  type ServerTransport,
  type UpstreamAuth
} from '@iss-ai/mcp-center-shared'

export const DEFAULT_TIMEOUT_MS = 120_000
const MIN_TIMEOUT_MS = 1_000
const MAX_TIMEOUT_MS = 600_000
const TRANSPORTS: readonly ServerTransport[] = ['builtin', 'stdio', 'http', 'sse']

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value
    .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    .map((item) => item.trim())
  return items.length > 0 ? items : undefined
}

function stringMap(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => typeof item === 'string')
    .map(([key, item]) => [key, String(item)] as const)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function slugId(): string {
  return `srv-${Math.random().toString(36).slice(2, 8)}`
}

/** 一个内置源的描述：由应用层按装配的工具集给出，core 不硬编码具体名字。 */
export interface BuiltinSourceDescriptor {
  id: string
  name?: string
  description?: string
}

/** 内置源的注册项：一个工具集一条，删掉后该源的工具不再出现在任何出口里。 */
export function defaultServers(
  now = new Date().toISOString(),
  builtins: readonly BuiltinSourceDescriptor[] = []
): ServerEntry[] {
  return builtins.map((source) => ({
    id: source.id,
    name: source.name ?? source.id,
    description: source.description ?? '内置工具集，读写与执行都受策略插件约束',
    transport: 'builtin' as const,
    enabled: true,
    expose: true,
    tags: ['builtin'],
    createdAt: now,
    updatedAt: now
  }))
}

/**
 * 解析一条注册项（新增或局部更新）。
 *
 * 注册项来自用户输入与配置文件，任何字段都可能缺失或写错：这里统一收紧为
 * 合法结构，并对 transport 与必填字段做交叉校验，错误直接抛出给人看。
 */
export function parseServerInput(
  raw: unknown,
  options: { existing: ServerEntry[]; previous?: ServerEntry }
): ServerEntry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('注册项必须是对象')
  }
  const input = raw as Partial<ServerEntry>
  const now = new Date().toISOString()

  const id = (text(input.id) ?? options.previous?.id ?? slugId()).toLowerCase()
  if (!SERVER_ID_PATTERN.test(id) || id.includes(TOOL_SEPARATOR)) {
    throw new Error('id 只能是小写字母开头的 2-32 位小写字母、数字或连字符')
  }
  const duplicated = options.existing.some((entry) => entry.id === id && entry.id !== options.previous?.id)
  if (duplicated) throw new Error(`MCP id 已存在：${id}`)

  const declared = input.transport ?? options.previous?.transport
  /**
   * 内置源的传输方式由装配决定：把一条 `builtin` 改成 stdio / http 只会造出
   * 一条永连不上的注册项（进程与工具集都不存在）。更新时锁死 transport，
   * 其余字段（开关、超时、名称）照常可改。
   */
  const transport: ServerTransport =
    options.previous?.transport === 'builtin'
      ? 'builtin'
      : declared && TRANSPORTS.includes(declared)
        ? declared
        : text(input.url)
          ? 'http'
          : 'stdio'

  // builtin 的 id 不再限定为单个 `local`：内置源由应用层按工具集装配，
  // id 的合法性已在上面的统一校验里覆盖。引用了未装配的内置源不是配置错误，
  // 发现层会把它标成 error 并说明原因。

  /**
   * 局部更新时「没提交」与「提交了空值」是两件事：前者沿用旧值，后者要清掉。
   * 只靠 `?? previous` 会让删光环境变量 / 请求头的编辑静默无效。
   */
  const given = (key: keyof ServerEntry): boolean => Object.prototype.hasOwnProperty.call(input, key)

  const entry: ServerEntry = {
    id,
    name: text(input.name) ?? options.previous?.name ?? id,
    description: given('description') ? text(input.description) : options.previous?.description,
    transport,
    enabled: typeof input.enabled === 'boolean' ? input.enabled : (options.previous?.enabled ?? true),
    expose: typeof input.expose === 'boolean' ? input.expose : (options.previous?.expose ?? true),
    tools: (() => {
      if (!given('tools')) return options.previous?.tools
      if (!input.tools || typeof input.tools !== 'object') return undefined
      const hasAllow = Object.prototype.hasOwnProperty.call(input.tools, 'allow')
      const hasDeny = Object.prototype.hasOwnProperty.call(input.tools, 'deny')
      const allow = hasAllow ? stringList(input.tools.allow) : options.previous?.tools?.allow
      const deny = hasDeny ? stringList(input.tools.deny) : options.previous?.tools?.deny
      return allow || deny ? { allow, deny } : undefined
    })(),
    tags: given('tags') ? stringList(input.tags) : options.previous?.tags,
    createdAt: options.previous?.createdAt ?? now,
    updatedAt: now
  }

  if (transport === 'builtin') {
    entry.env = given('env') ? stringMap(input.env) : options.previous?.env
  } else if (transport === 'stdio') {
    const command = text(input.command) ?? options.previous?.command
    if (!command) throw new Error('stdio 的 MCP 需要 command')
    entry.command = command
    entry.args = given('args') ? stringList(input.args) : options.previous?.args
    entry.env = given('env') ? stringMap(input.env) : options.previous?.env
    entry.cwd = given('cwd') ? text(input.cwd) : options.previous?.cwd
  } else if (transport === 'http' || transport === 'sse') {
    const url = text(input.url) ?? options.previous?.url
    if (!url || !isHttpUrl(url)) throw new Error('http / sse 的 MCP 需要合法的 http(s) 地址')
    entry.url = url
    entry.headers = given('headers') ? stringMap(input.headers) : options.previous?.headers
    const auth = given('auth') ? parseUpstreamAuth(input.auth, options.previous?.auth) : options.previous?.auth
    if (auth) entry.auth = auth
  }

  const exitAuth = given('exitAuth')
    ? normalizeEndpointAuth(input.exitAuth, options.previous?.exitAuth)
    : options.previous?.exitAuth
  if (exitAuth) entry.exitAuth = exitAuth

  const timeoutMs = given('timeoutMs') ? parseOptionalTimeout(input.timeoutMs) : options.previous?.timeoutMs
  if (timeoutMs !== undefined) entry.timeoutMs = timeoutMs

  return entry
}

function parseUpstreamAuth(raw: unknown, previous?: UpstreamAuth): UpstreamAuth | undefined {
  if (raw === null || raw === undefined) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const type = typeof obj.type === 'string' ? obj.type.trim() : ''
  if (!type || type === 'none') return undefined
  if (type === 'bearer') {
    const prevToken = previous?.type === 'bearer' ? previous.token : undefined
    const token = text(obj.token) ?? prevToken
    if (!token) throw new Error('Bearer 认证需要 token')
    return { type: 'bearer', token }
  }
  if (type === 'api-key') {
    const prevVal = previous?.type === 'api-key' ? previous.value : undefined
    const value = text(obj.value) ?? prevVal
    if (!value) throw new Error('API Key 认证需要 value')
    const location = obj.in === 'query' ? 'query' : 'header'
    const header = text(obj.header)
    const prefix = text(obj.prefix)
    const queryParam = text(obj.queryParam)
    return {
      type: 'api-key',
      in: location,
      value,
      ...(header ? { header } : {}),
      ...(prefix ? { prefix } : {}),
      ...(queryParam ? { queryParam } : {})
    }
  }
  if (type === 'basic') {
    const prevUser = previous?.type === 'basic' ? previous.username : undefined
    const prevPass = previous?.type === 'basic' ? previous.password : undefined
    const username = text(obj.username) ?? prevUser
    const password = typeof obj.password === 'string' && obj.password !== '' ? obj.password : prevPass
    if (!username) throw new Error('Basic 认证需要 username')
    return { type: 'basic', username, password: password ?? '' }
  }
  if (type === 'oauth') {
    const prevSecret = previous?.type === 'oauth' ? previous.clientSecret : undefined
    const clientId = text(obj.clientId)
    const clientSecret = Object.prototype.hasOwnProperty.call(obj, 'clientSecret') ? text(obj.clientSecret) : prevSecret
    const scopes = stringList(obj.scopes)
    const redirectUrl = text(obj.redirectUrl)
    return {
      type: 'oauth',
      ...(clientId ? { clientId } : {}),
      ...(clientSecret ? { clientSecret } : {}),
      ...(scopes ? { scopes } : {}),
      ...(redirectUrl ? { redirectUrl } : {})
    }
  }
  throw new Error(`不支持的上游认证方式：${type}`)
}

function parseOptionalTimeout(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(parsed)))
}

/**
 * 归一化配置文件里的整个列表：单条写坏只丢这一条，不让整份配置失效。
 * `raw` 不是数组时沿用默认值。
 */
export function normalizeServers(raw: unknown, fallback: ServerEntry[]): ServerEntry[] {
  if (!Array.isArray(raw)) return fallback
  const entries: ServerEntry[] = []
  for (const item of raw) {
    try {
      entries.push(parseServerInput(item, { existing: entries }))
    } catch {
      // 跳过坏条目：其余 MCP 仍然可用，控制台会显示实际生效的列表。
    }
  }
  return entries
}

/**
 * 将应用新装配的内置源补齐到已有 `servers` 列表中：
 * - 已存在同 id 项（无论 builtin 还是外部）保持原样；
 * - 记录在 `removedBuiltins` 中的视为用户主动移除，不再补回；
 * - 其余新内置源按默认配置追加到列表末尾。
 */
export function mergeNewBuiltins(
  servers: ServerEntry[],
  builtins: readonly BuiltinSourceDescriptor[],
  removedBuiltins: readonly string[] = [],
  now = new Date().toISOString()
): { servers: ServerEntry[]; added: string[] } {
  if (builtins.length === 0) return { servers, added: [] }
  const existingIds = new Set(servers.map((entry) => entry.id))
  const removedIds = new Set(removedBuiltins)
  const missing = builtins.filter((source) => !existingIds.has(source.id) && !removedIds.has(source.id))
  if (missing.length === 0) return { servers, added: [] }
  const appended = defaultServers(now, missing)
  return {
    servers: [...servers, ...appended],
    added: appended.map((entry) => entry.id)
  }
}
