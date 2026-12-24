import type { ServerToolFilter } from './registry.js'

/**
 * 对外集成 API Key 模型与纯校验逻辑。
 *
 * 同时服务于 `/api/v1/*` 开放 API 与 `/mcp/<endpointId>` MCP 出口：
 * - 明文 token 仅在创建时返回一次，配置里只持久化 SHA-256 哈希与前缀预览；
 * - 通过 `scopes`、`endpoints` 白名单、`tools` 过滤与 `expiresAt` 实现最小权限隔离。
 */
export const API_KEY_SCOPES = ['invoke', 'read', 'admin'] as const
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number]

export interface ApiKeyRecord {
  id: string
  name: string
  /** 前缀预览（例如 `mc_a1b2c3d4`），用于在控制台与日志中识别。 */
  prefix: string
  /** 完整密钥的 SHA-256 十六进制摘要。 */
  tokenHash: string
  scopes: ApiKeyScope[]
  /** 可选出口白名单；省略或为空表示允许访问全部出口。 */
  endpoints?: string[]
  /** 可选工具级过滤（allow / deny，支持通配符），在同一出口下按 Key 二次裁剪工具。 */
  tools?: ServerToolFilter
  /** 可选过期时间（ISO 字符串）。 */
  expiresAt?: string
  enabled: boolean
  createdAt: string
  lastUsedAt?: string
}

/** 对外 / 控制台返回的安全视图（不包含 `tokenHash`）。 */
export type ApiKeyPublic = Omit<ApiKeyRecord, 'tokenHash'>

const SCOPE_SET = new Set<string>(API_KEY_SCOPES)

export function normalizeApiKeyScopes(value: unknown, fallback: ApiKeyScope[] = ['invoke', 'read']): ApiKeyScope[] {
  if (!Array.isArray(value)) return [...fallback]
  const picked = value.filter((item): item is ApiKeyScope => typeof item === 'string' && SCOPE_SET.has(item))
  const unique = [...new Set(picked)]
  return unique.length > 0 ? unique : [...fallback]
}

export function normalizeApiKeyEndpoints(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = [
    ...new Set(
      value
        .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
        .map((item) => item.trim().toLowerCase())
    )
  ]
  if (items.length === 0 || items.includes('*')) return undefined
  return items
}

export function normalizeApiKeyTools(value: unknown): ServerToolFilter | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as { allow?: unknown; deny?: unknown }
  const clean = (list: unknown): string[] | undefined => {
    if (!Array.isArray(list)) return undefined
    const items = [
      ...new Set(
        list.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map((s) => s.trim())
      )
    ]
    return items.length > 0 ? items : undefined
  }
  const allow = clean(raw.allow)
  const deny = clean(raw.deny)
  return allow || deny ? { ...(allow ? { allow } : {}), ...(deny ? { deny } : {}) } : undefined
}

export function normalizeApiKeyExpiresAt(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const time = Date.parse(value.trim())
  if (!Number.isFinite(time)) return undefined
  return new Date(time).toISOString()
}

export function normalizeApiKeys(raw: unknown): ApiKeyRecord[] {
  if (!Array.isArray(raw)) return []
  const records: ApiKeyRecord[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const candidate = item as Partial<ApiKeyRecord>
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : ''
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : ''
    const prefix = typeof candidate.prefix === 'string' ? candidate.prefix.trim() : ''
    const tokenHash = typeof candidate.tokenHash === 'string' ? candidate.tokenHash.trim().toLowerCase() : ''
    if (!id || !name || !prefix || !/^[a-f0-9]{64}$/.test(tokenHash) || seen.has(id)) continue
    seen.add(id)
    const endpoints = normalizeApiKeyEndpoints(candidate.endpoints)
    const tools = normalizeApiKeyTools(candidate.tools)
    const expiresAt = normalizeApiKeyExpiresAt(candidate.expiresAt)
    const lastUsedAt =
      typeof candidate.lastUsedAt === 'string' && candidate.lastUsedAt.trim() ? candidate.lastUsedAt.trim() : undefined
    records.push({
      id,
      name,
      prefix,
      tokenHash,
      scopes: normalizeApiKeyScopes(candidate.scopes),
      ...(endpoints ? { endpoints } : {}),
      ...(tools ? { tools } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      enabled: typeof candidate.enabled === 'boolean' ? candidate.enabled : true,
      createdAt:
        typeof candidate.createdAt === 'string' && candidate.createdAt.trim()
          ? candidate.createdAt.trim()
          : new Date().toISOString(),
      ...(lastUsedAt ? { lastUsedAt } : {})
    })
  }
  return records
}

export function toPublicApiKey(record: ApiKeyRecord): ApiKeyPublic {
  const { tokenHash: _hidden, ...pub } = record
  return pub
}

/** `admin` 自动拥有全部权限。 */
export function apiKeyHasScope(key: Pick<ApiKeyRecord, 'scopes'>, required: ApiKeyScope): boolean {
  if (key.scopes.includes('admin')) return true
  return key.scopes.includes(required)
}

/** 未配置 `endpoints` 白名单时放行全部出口。 */
export function apiKeyAllowsEndpoint(key: Pick<ApiKeyRecord, 'endpoints'>, endpointId: string): boolean {
  if (!key.endpoints || key.endpoints.length === 0) return true
  return key.endpoints.includes(endpointId)
}

export function isApiKeyExpired(key: Pick<ApiKeyRecord, 'expiresAt'>, nowMs = Date.now()): boolean {
  if (!key.expiresAt) return false
  const time = Date.parse(key.expiresAt)
  return Number.isFinite(time) && time <= nowMs
}
