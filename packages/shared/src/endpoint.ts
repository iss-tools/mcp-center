import type { EndpointAuthConfig, EndpointAuthMode } from './auth.js'
import type { ServerEntry } from './registry.js'

export type { EndpointAuthConfig, EndpointAuthMode }

/**
 * 出口：一份轻量「工具集合视图 / 命名空间」。
 *
 * 权限控制统一收口到主体凭证（API Key / OAuth 2.1）与全局 `defaultExitAuth`，
 * 出口本身不再维护独立鉴权策略、专属通道密钥或重复的工具过滤。
 *
 * 有两种出口，区别只在「谁创建它」：
 * - **MCP 自带出口**（kind: `mcp`）由注册项派生，不落盘：`/mcp/<id>`。
 * - **分组**（kind: `group`）由用户创建并落盘，把多个 MCP 聚合成一个视图。
 */
export type EndpointTransport = 'stdio' | 'http' | 'relay'

/**
 * 工具命名策略。
 *
 * `auto`：出口只含一个源时直接暴露 `fs_read`，含多个源时保留 `files__fs_read` 避免重名。
 */
export type EndpointNaming = 'auto' | 'qualified' | 'flat'

export const DEFAULT_ENDPOINT_ID = 'all'

/** 与源 id 同规则：小写字母开头，2-32 位，不能含 `__` 分隔符。 */
export const ENDPOINT_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/

export interface Endpoint {
  /** 出口标识，同时是 HTTP 出口的路径段与 stdio / relay 的选择参数。 */
  id: string
  name: string
  description?: string
  /** `'*'` 表示全部已注册的源；否则是显式列举的源 id。 */
  sources: string[] | '*'
  naming: EndpointNaming
  /** 这个出口挂在哪些物理通道上。stdio 全局只能有一个出口占用。 */
  transports: EndpointTransport[]
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export type EndpointInput = Partial<Omit<Endpoint, 'createdAt' | 'updatedAt'>> & {
  sources?: string[] | '*'
}

const TRANSPORTS: readonly EndpointTransport[] = ['stdio', 'http', 'relay']
const NAMINGS: readonly EndpointNaming[] = ['auto', 'qualified', 'flat']
const AUTH_MODES: readonly EndpointAuthMode[] = ['local-open', 'required', 'none']

/** 计算全局生效的出口认证策略（默认 `local-open` + 允许 OAuth）。 */
export function effectiveEndpointAuth(config?: EndpointAuthConfig): Required<EndpointAuthConfig> {
  const mode = config?.mode && AUTH_MODES.includes(config.mode) ? config.mode : 'local-open'
  const allowOAuth = config?.allowOAuth !== false
  return { mode, allowOAuth }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** 归一化一条出口定义。 */
export function normalizeEndpoint(input: unknown, previous?: Endpoint): Endpoint {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('出口必须是对象')
  }
  const raw = input as EndpointInput
  const now = new Date().toISOString()
  const id = (text(raw.id) ?? previous?.id ?? '').toLowerCase()
  if (!ENDPOINT_ID_PATTERN.test(id) || id.includes('__')) {
    throw new Error('出口 id 只能是小写字母开头的 2-32 位小写字母、数字或连字符')
  }

  const given = (key: keyof EndpointInput): boolean => Object.prototype.hasOwnProperty.call(raw, key)

  const sources: string[] | '*' = given('sources')
    ? raw.sources === '*'
      ? '*'
      : Array.isArray(raw.sources)
        ? raw.sources
            .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
            .map((item) => item.trim())
        : (previous?.sources ?? '*')
    : (previous?.sources ?? '*')

  const transports = (() => {
    const declared = Array.isArray(raw.transports) ? raw.transports : undefined
    const picked = (declared ?? previous?.transports ?? ['stdio', 'relay', 'http']).filter(
      (item): item is EndpointTransport => TRANSPORTS.includes(item as EndpointTransport)
    )
    return [...new Set(picked)]
  })()
  if (transports.length === 0) throw new Error('出口至少要挂一种传输（stdio / http / relay）')

  const naming = NAMINGS.includes(raw.naming as EndpointNaming)
    ? (raw.naming as EndpointNaming)
    : (previous?.naming ?? 'auto')

  return {
    id,
    name: text(raw.name) ?? previous?.name ?? id,
    description: given('description') ? text(raw.description) : previous?.description,
    sources,
    naming,
    transports,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : (previous?.enabled ?? true),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now
  }
}

/** 默认分组：全量聚合中心出口。 */
export function defaultEndpoints(now = new Date().toISOString()): Endpoint[] {
  return [
    {
      id: DEFAULT_ENDPOINT_ID,
      name: '全部工具',
      description: '聚合所有已注册的 MCP，工具名带 mcpId__ 前缀',
      sources: '*',
      naming: 'auto',
      transports: ['stdio', 'relay', 'http'],
      enabled: true,
      createdAt: now,
      updatedAt: now
    }
  ]
}

/** 把出口的 `'*'` 展开成实际源列表；引用了不存在的源时静默跳过。 */
export function resolveEndpointSources(endpoint: Endpoint, available: string[]): string[] {
  if (endpoint.sources === '*') return [...available]
  const seen = new Set(available)
  return endpoint.sources.filter((id) => seen.has(id))
}

/** 实际生效的命名策略：`auto` 取决于展开后的源数量。 */
export function effectiveNaming(endpoint: Endpoint, sourceCount: number): 'flat' | 'qualified' {
  if (endpoint.naming === 'auto') return sourceCount === 1 ? 'flat' : 'qualified'
  return endpoint.naming
}

/** 归一化配置里的出口列表：单条写坏只丢这一条。 */
export function normalizeEndpoints(raw: unknown, fallback: Endpoint[]): Endpoint[] {
  if (!Array.isArray(raw)) return fallback
  const endpoints: Endpoint[] = []
  for (const item of raw) {
    try {
      const endpoint = normalizeEndpoint(item)
      if (endpoints.some((existing) => existing.id === endpoint.id)) continue
      endpoints.push(endpoint)
    } catch {
      // 跳过坏条目
    }
  }
  return endpoints.length > 0 ? endpoints : fallback
}

/** stdio 是进程独占的 stdin/stdout：全局只能有一个出口声明它。 */
export function stdioEndpointOf(endpoints: Endpoint[]): Endpoint | undefined {
  return endpoints.find((endpoint) => endpoint.enabled && endpoint.transports.includes('stdio'))
}

/** 控制台用的出口视图。 */
export interface EndpointSummary {
  kind: EndpointKind
  id: string
  name: string
  description?: string
  enabled: boolean
  sources: string[]
  allSources: boolean
  naming: 'flat' | 'qualified'
  transports: EndpointTransport[]
  toolCount: number
  path: string
}

export type EndpointKind = 'mcp' | 'group'

/** 从注册项派生它的自带快捷出口（单源、扁平命名）。 */
export function serverEndpoint(entry: ServerEntry): Endpoint {
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    sources: [entry.id],
    naming: 'flat',
    transports: ['http'],
    enabled: entry.enabled && entry.expose,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt
  }
}
