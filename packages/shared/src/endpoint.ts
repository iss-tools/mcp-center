import { normalizeEndpointAuth, type EndpointAuthConfig, type EndpointAuthMode } from './auth.js'
import type { ServerEntry, ServerToolFilter } from './registry.js'
import { matchesToolPattern, qualifyTool } from './tool-name.js'

export type { EndpointAuthConfig, EndpointAuthMode }

/**
 * 出口：一份「哪些源的哪些工具」的视图。
 *
 * 源（Source）是工具的来源——内置工具集或注册的外部 MCP；出口是对外呈现的
 * 组合方式。同一个源可以出现在多个出口里，同一个出口也能同时挂多种传输。
 *
 * 有两种出口，区别只在「谁创建它」：
 *
 * - **MCP 自带出口**（kind: `mcp`）由注册项派生，不落盘：注册一个 MCP 就自动
 *   有一条 `/mcp/<id>`，删掉 MCP 它跟着消失，不会出现「出口指向一个不存在的源」。
 * - **分组**（kind: `group`）由用户创建并落盘，挑几个 MCP 聚合到一个地址下。
 */
export type EndpointTransport = 'stdio' | 'http' | 'relay'

/**
 * 工具命名策略。
 *
 * `auto`：出口只含一个源时直接暴露 `fs_read`，含多个源时保留 `files__fs_read`
 * 避免重名。挂到 Claude Desktop 这类客户端时，单源出口的名字才自然。
 */
export type EndpointNaming = 'auto' | 'qualified' | 'flat'

export const DEFAULT_ENDPOINT_ID = 'all'

/** 与源 id 同规则：小写字母开头，2-32 位，不能含 `__` 分隔符。 */
export const ENDPOINT_ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/

/** 分组独立访问凭证（channel）格式，与全局 channel 一致。 */
export const ENDPOINT_CHANNEL_PATTERN = /^[A-Za-z0-9_-]{8,64}$/

export interface Endpoint {
  /** 出口标识，同时是 HTTP 出口的路径段与 stdio / relay 的选择参数。 */
  id: string
  name: string
  description?: string
  /** `'*'` 表示全部已注册的源；否则是显式列举的源 id。 */
  sources: string[] | '*'
  /** 在源自身的 allow / deny 之上再收一层。 */
  tools?: ServerToolFilter
  naming: EndpointNaming
  /** 这个出口挂在哪些物理通道上。stdio 全局只能有一个出口占用。 */
  transports: EndpointTransport[]
  /** 分组专属中继凭证（channel）；留空则沿用全局 channel，设置后仅限访问本分组。 */
  channel?: string
  /** HTTP 出口认证策略；省略时按 `local-open` 生效。 */
  auth?: EndpointAuthConfig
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

export function effectiveEndpointAuth(endpoint?: Pick<Endpoint, 'auth'>): Required<EndpointAuthConfig> {
  const mode = endpoint?.auth?.mode && AUTH_MODES.includes(endpoint.auth.mode) ? endpoint.auth.mode : 'local-open'
  return {
    mode,
    allowOAuth: endpoint?.auth?.allowOAuth !== false
  }
}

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

/**
 * 归一化一条出口定义。
 *
 * 出口来自控制台输入与配置文件，字段可能缺失或写错：这里只保证结构合法，
 * 引用了不存在的源不算错误——那个源只是不出现在视图里，控制台会标出来。
 */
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
    // 去重但不排序：顺序即控制台的呈现顺序。
    return [...new Set(picked)]
  })()
  if (transports.length === 0) throw new Error('出口至少要挂一种传输（stdio / http / relay）')

  const naming = NAMINGS.includes(raw.naming as EndpointNaming)
    ? (raw.naming as EndpointNaming)
    : (previous?.naming ?? 'auto')

  const hasTools = given('tools')
  const rawTools = raw.tools
  let allow: string[] | undefined = previous?.tools?.allow
  let deny: string[] | undefined = previous?.tools?.deny
  if (hasTools) {
    if (rawTools === null || rawTools === undefined) {
      allow = undefined
      deny = undefined
    } else if (typeof rawTools === 'object') {
      if (Object.prototype.hasOwnProperty.call(rawTools, 'allow')) {
        allow = stringList(rawTools.allow)
      }
      if (Object.prototype.hasOwnProperty.call(rawTools, 'deny')) {
        deny = stringList(rawTools.deny)
      }
    }
  }

  const hasChannel = given('channel')
  let channel: string | undefined = previous?.channel
  if (hasChannel) {
    const rawChannel = (raw as { channel?: unknown }).channel
    if (rawChannel === null || rawChannel === undefined || (typeof rawChannel === 'string' && !rawChannel.trim())) {
      channel = undefined
    } else if (typeof rawChannel === 'string' && ENDPOINT_CHANNEL_PATTERN.test(rawChannel.trim())) {
      channel = rawChannel.trim()
    } else {
      throw new Error('分组凭证只能是 8-64 位字母、数字、下划线或连字符')
    }
  }

  const auth = given('auth') ? normalizeEndpointAuth((raw as { auth?: unknown }).auth, previous?.auth) : previous?.auth

  return {
    id,
    name: text(raw.name) ?? previous?.name ?? id,
    description: given('description') ? text(raw.description) : previous?.description,
    sources,
    tools: allow || deny ? { allow, deny } : undefined,
    naming,
    transports,
    ...(channel ? { channel } : {}),
    ...(auth ? { auth } : {}),
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : (previous?.enabled ?? true),
    createdAt: previous?.createdAt ?? now,
    updatedAt: now
  }
}

/** 默认分组：全量聚合，行为与「没有分组概念」时完全一致。 */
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

/** 出口级的工具过滤（源级过滤已在上游注册项里做过），同时支持裸名与 `serverId__tool`。 */
export function endpointAllowsTool(endpoint: Endpoint, tool: string, serverId?: string): boolean {
  const filter = endpoint.tools
  if (!filter) return true
  const candidates = serverId ? [tool, qualifyTool(serverId, tool)] : [tool]
  const matches = (pattern: string) => candidates.some((name) => matchesToolPattern(pattern, name))
  if (filter.deny?.some(matches)) return false
  if (filter.allow?.length) return filter.allow.some(matches)
  return true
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
      // 跳过坏条目：其余出口照常工作。
    }
  }
  return endpoints.length > 0 ? endpoints : fallback
}

/** stdio 是进程独占的 stdin/stdout：全局只能有一个出口声明它。 */
export function stdioEndpointOf(endpoints: Endpoint[]): Endpoint | undefined {
  return endpoints.find((endpoint) => endpoint.enabled && endpoint.transports.includes('stdio'))
}

/** 控制台用的出口视图：算好的工具数与相对地址，前端不再自己拼。 */
export interface EndpointSummary {
  /** `mcp` 是注册项自带的出口，`group` 是用户建的分组。 */
  kind: EndpointKind
  id: string
  name: string
  description?: string
  enabled: boolean
  sources: string[]
  /** `true` 表示 `sources: '*'`：连将来新注册的 MCP 也自动包含。 */
  allSources: boolean
  naming: 'flat' | 'qualified'
  transports: EndpointTransport[]
  /** 分组专属中继凭证；未开启独立凭证时为空。 */
  channel?: string
  /** 出口认证策略。 */
  auth?: EndpointAuthConfig
  /** 出口级工具过滤规则，供控制台回显与编辑。 */
  tools?: ServerToolFilter
  toolCount: number
  /** 相对地址，例如 `/mcp/coding`；stdio 出口没有路径。 */
  path: string
}

export type EndpointKind = 'mcp' | 'group'

/**
 * 从注册项派生它的自带出口。
 *
 * 单源、扁平命名：客户端看到的就是 `fs_read` 这样的裸工具名，不需要理解
 * `serverId__` 前缀。传输只挂 http——stdio 是进程独占的，派生出口抢它会让
 * 每个 MCP 都想占一条 stdin/stdout。
 */
export function serverEndpoint(entry: ServerEntry): Endpoint {
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    sources: [entry.id],
    naming: 'flat',
    transports: ['http'],
    ...(entry.exitAuth ? { auth: entry.exitAuth } : {}),
    // 只有「启用且暴露」的 MCP 才该有可用的地址；否则地址存在但点开是 404。
    enabled: entry.enabled && entry.expose,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt
  }
}
