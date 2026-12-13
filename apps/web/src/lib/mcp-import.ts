import { useI18n } from '@/composables/useI18n'

/**
 * 粘贴一份标准 MCP 配置，解析成注册项。
 *
 * 认这几种形态（都来自真实客户端）：
 *
 * ```jsonc
 * { "mcpServers": { "fs": { "command": "npx", "args": ["-y", "…"] } } }   // Claude Desktop / Cursor
 * { "servers":    { "fs": { "type": "http", "url": "https://…" } } }      // VS Code
 * { "fs": { "command": "…" } }                                            // 直接给映射
 * { "command": "…", "args": ["…"] }                                       // 单条，无名字
 * [{ "name": "fs", "command": "…" }]                                      // 数组
 * ```
 *
 * 解析只做「结构 → 字段」的翻译，不做校验：id 冲突、命令不存在这类问题
 * 由服务端注册时统一报错，这里只负责把能看懂的部分变成可提交的草稿。
 */

export type ImportTransport = 'stdio' | 'http' | 'sse'

export interface ImportedMcp {
  id: string
  name: string
  description?: string
  transport: ImportTransport
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface ImportResult {
  mcps: ImportedMcp[]
  /** 单条解析失败的原因；不影响其它条目。 */
  problems: string[]
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function toArgs(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.filter((item): item is string => typeof item === 'string').map((item) => item.trim())
    return items.some(Boolean) ? items.filter(Boolean) : undefined
  }
  // 有些配置把参数写成一行字符串，按空白拆开是唯一合理的解释。
  if (typeof value === 'string' && value.trim()) return value.trim().split(/\s+/)
  return undefined
}

function toMap(value: unknown): Record<string, string> | undefined {
  if (!isObject(value)) return undefined
  const entries = Object.entries(value)
    .filter(([, item]) => item !== null && item !== undefined && typeof item !== 'object')
    .map(([key, item]) => [key, String(item)] as const)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

/** 把任意名字压成合法 id：小写、字母开头、2–32 位、只含字母数字与连字符。 */
export function slugifyId(raw: string): string {
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  if (!base) return 'mcp'
  const headed = /^[a-z]/.test(base) ? base : `m${base}`
  const trimmed = headed.replace(/-+$/, '')
  return trimmed.length >= 2 ? trimmed : `${trimmed}x`
}

/** 一条「没有外层包裹」的配置：直接带 command 或 url。 */
function looksLikeServer(value: Record<string, unknown>): boolean {
  return text(value.command) !== undefined || text(value.url) !== undefined
}

/** 从一条配置里认出传输方式：有 url 走远程，有 command 走本地进程。 */
function detectTransport(cfg: Record<string, unknown>): ImportTransport | undefined {
  const declared = (text(cfg.type) ?? text(cfg.transport) ?? '').toLowerCase()
  const url = text(cfg.url)
  if (url) return declared.includes('sse') ? 'sse' : 'http'
  if (text(cfg.command)) return 'stdio'
  return undefined
}

function collect(value: unknown): { name: string; cfg: Record<string, unknown> }[] {
  if (Array.isArray(value)) {
    return value.map((item, index) => ({
      name: text((isObject(item) ? (item.name ?? item.id) : undefined) as unknown) ?? `mcp-${index + 1}`,
      cfg: isObject(item) ? item : {}
    }))
  }
  if (!isObject(value)) return []
  return Object.entries(value).map(([name, cfg]) => ({ name, cfg: isObject(cfg) ? cfg : {} }))
}

/** 从一份粘贴进来的配置里找出「名字 → 单条配置」的映射，兼容五种外层形态。 */
function locateEntries(root: unknown): { name: string; cfg: Record<string, unknown> }[] | string {
  const { t } = useI18n()
  if (Array.isArray(root)) return collect(root)
  if (!isObject(root)) return t('import.err.topLevel')

  // 无名字的单条配置：直接贴 `{"command": "..."}`
  if (looksLikeServer(root)) {
    return [{ name: text(root.name) ?? text(root.id) ?? 'mcp', cfg: root }]
  }
  if (isObject(root.mcpServers)) return collect(root.mcpServers)
  if (isObject(root.servers)) return collect(root.servers)
  if (isObject(root.mcp)) {
    const nested = root.mcp
    if (isObject(nested.servers)) return collect(nested.servers)
  }
  // 直接把映射贴在顶层
  const mapped = collect(root)
  if (mapped.length > 0) return mapped
  return t('import.err.noStructure')
}

export function parseMcpConfig(raw: string): ImportResult {
  const { t } = useI18n()
  const problems: string[] = []
  const trimmed = raw.trim()
  if (!trimmed) return { mcps: [], problems }

  let root: unknown
  try {
    root = JSON.parse(trimmed) as unknown
  } catch (error) {
    return {
      mcps: [],
      problems: [t('import.err.invalidJson', { error: error instanceof Error ? error.message : String(error) })]
    }
  }

  const located = locateEntries(root)
  if (typeof located === 'string') return { mcps: [], problems: [located] }

  const taken = new Set<string>()
  const mcps: ImportedMcp[] = []
  for (const { name, cfg } of located) {
    const transport = detectTransport(cfg)
    if (!transport) {
      problems.push(t('import.err.missingCommandOrUrl', { name }))
      continue
    }
    const source = text(cfg.name) ?? name
    const baseId = slugifyId(text(cfg.id) ?? name)
    let id = baseId
    // 同一批里重名：先按序号长度截断再查重，避免超过 32 位或二次撞名。
    if (taken.has(id)) {
      let index = 2
      while (true) {
        const suffix = `-${index}`
        const prefix = baseId.slice(0, 32 - suffix.length).replace(/-+$/, '') || 'm'
        const candidate = `${prefix}${suffix}`
        if (!taken.has(candidate)) {
          id = candidate
          break
        }
        index += 1
      }
    }
    taken.add(id)

    const mcp: ImportedMcp = { id, name: source, transport }
    const description = text(cfg.description)
    if (description) mcp.description = description
    const timeout = Number(cfg.timeoutMs)
    if (Number.isFinite(timeout) && timeout > 0) mcp.timeoutMs = Math.round(timeout)
    if (transport === 'stdio') {
      mcp.command = text(cfg.command)
      mcp.args = toArgs(cfg.args)
      mcp.env = toMap(cfg.env)
      mcp.cwd = text(cfg.cwd)
      if (!mcp.command) {
        problems.push(t('import.err.missingStdioCommand', { name }))
        continue
      }
    } else {
      mcp.url = text(cfg.url)
      mcp.headers = toMap(cfg.headers)
    }
    mcps.push(mcp)
  }

  if (mcps.length === 0 && problems.length === 0) problems.push(t('import.err.noneParsed'))
  return { mcps, problems }
}

/** 反过来：生成给客户端直连 MCP Center 出口的 `mcpServers` 片段（始终走 Streamable HTTP 网关，不暴露上游命令或密钥）。 */
export function toMcpServersConfig(entry: { id: string; transport?: string }, url: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        [entry.id]: {
          type: 'http',
          url
        }
      }
    },
    null,
    2
  )
}

/** 一段「注册项」的最小结构：编辑弹窗只需要这些字段。 */
export interface RegistrationSource {
  id: string
  name: string
  description?: string
  transport: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  timeoutMs?: number
}

/**
 * 注册项 → 配置文本（编辑弹窗的 JSON 面板预填这一段）。
 *
 * 与 `toMcpServersConfig` 的区别：那个给客户端用，`url` 是出口地址；这个给
 * 注册表用，`url` 是上游自己的地址，所以来回粘贴不会把入口写成出口。
 */
export function toRegistrationConfig(entry: RegistrationSource): string {
  const body: Record<string, unknown> = { type: entry.transport, name: entry.name }
  if (entry.description) body.description = entry.description
  if (entry.transport === 'stdio') {
    body.command = entry.command
    body.args = entry.args
    body.env = entry.env
    body.cwd = entry.cwd
  } else {
    body.url = entry.url
    body.headers = entry.headers
  }
  body.timeoutMs = entry.timeoutMs
  for (const key of Object.keys(body)) {
    if (body[key] === undefined) delete body[key]
  }
  return JSON.stringify({ mcpServers: { [entry.id]: body } }, null, 2)
}
