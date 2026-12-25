import type { ApiKeyScope } from './api-key.js'
import type { ServerToolFilter, UpstreamAuth } from './registry.js'
import { matchesToolPattern, qualifyTool } from './tool-name.js'

/**
 * 出口认证策略：
 * - `local-open`（默认）：127.0.0.1 本机直连免密，非本机/隧道/反代来源必须携带有效凭证；
 * - `required`：无论本机还是远端，一律必须携带 API Key 或 OAuth 2.1 令牌；
 * - `none`：显式允许匿名访问（仅用于公开只读工具或外层反代已做统一鉴权）。
 */
export type EndpointAuthMode = 'local-open' | 'required' | 'none'

export interface EndpointAuthConfig {
  mode: EndpointAuthMode
  /** 是否允许标准 MCP OAuth 2.1 授权流程（默认 true）。 */
  allowOAuth?: boolean
}

const ENDPOINT_AUTH_MODES: readonly EndpointAuthMode[] = ['local-open', 'required', 'none']

export function normalizeEndpointAuth(raw: unknown, previous?: EndpointAuthConfig): EndpointAuthConfig | undefined {
  if (raw === null || raw === undefined) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) return previous
  const candidate = raw as Partial<EndpointAuthConfig>
  const mode = ENDPOINT_AUTH_MODES.includes(candidate.mode as EndpointAuthMode)
    ? (candidate.mode as EndpointAuthMode)
    : (previous?.mode ?? 'local-open')
  const allowOAuth = typeof candidate.allowOAuth === 'boolean' ? candidate.allowOAuth : (previous?.allowOAuth ?? true)
  return { mode, allowOAuth }
}

export type PrincipalKind = 'local' | 'api-key' | 'oauth'

export interface PrincipalSummary {
  kind: PrincipalKind
  id: string
  name: string
}

export interface AuthPrincipal extends PrincipalSummary {
  scopes: ApiKeyScope[]
  /** 省略或为空表示允许访问全部出口。 */
  endpoints?: string[]
  /** 可选工具级二次过滤（在出口视图之上叠加）。 */
  tools?: ServerToolFilter
}

export interface OAuthGrantPublic {
  id: string
  clientId: string
  clientName: string
  endpoints?: string[]
  scopes: ApiKeyScope[]
  tools?: ServerToolFilter
  createdAt: string
  expiresAt?: string
  lastUsedAt?: string
}

export interface PendingOAuthAuthorization {
  id: string
  clientId: string
  clientName: string
  endpoints?: string[]
  redirectUri: string
  scopes: ApiKeyScope[]
  createdAt: string
  expiresAt: string
}

export function toPrincipalSummary(principal?: AuthPrincipal): PrincipalSummary | undefined {
  if (!principal) return undefined
  return { kind: principal.kind, id: principal.id, name: principal.name }
}

/** 校验主体是否拥有指定权限（`admin` 自动拥有全部权限）。 */
export function principalHasScope(principal: Pick<AuthPrincipal, 'scopes'>, required: ApiKeyScope): boolean {
  return principal.scopes.includes('admin') || principal.scopes.includes(required)
}

export function principalAllowsEndpoint(principal: Pick<AuthPrincipal, 'endpoints'>, endpointId: string): boolean {
  if (!principal.endpoints || principal.endpoints.length === 0) return true
  return principal.endpoints.includes(endpointId)
}

export function principalAllowsTool(
  principal: Pick<AuthPrincipal, 'tools'> | undefined,
  tool: string,
  serverId?: string
): boolean {
  const filter = principal?.tools
  if (!filter) return true
  const candidates = serverId ? [tool, qualifyTool(serverId, tool)] : [tool]
  const matches = (pattern: string) => candidates.some((name) => matchesToolPattern(pattern, name))
  if (filter.deny?.some(matches)) return false
  if (filter.allow?.length) return filter.allow.some(matches)
  return true
}

function maskSecret(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  // 环境变量引用（如 ${GITHUB_TOKEN}）本身不是明文，原样保留便于辨识
  if (/^\$\{[A-Za-z_][A-Za-z0-9_]*(?::-[^}]*)?\}$/.test(trimmed)) return trimmed
  if (trimmed.length <= 8) return '••••••••'
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`
}

/** 返回适合日志或安全展示的上游认证脱敏副本。 */
export function redactUpstreamAuth(auth?: UpstreamAuth): UpstreamAuth | undefined {
  if (!auth || auth.type === 'none') return auth
  if (auth.type === 'bearer') return { type: 'bearer', token: maskSecret(auth.token) }
  if (auth.type === 'api-key') {
    return {
      ...auth,
      value: maskSecret(auth.value)
    }
  }
  if (auth.type === 'basic') {
    return { type: 'basic', username: auth.username, password: maskSecret(auth.password) }
  }
  return {
    ...auth,
    ...(auth.clientSecret ? { clientSecret: maskSecret(auth.clientSecret) } : {})
  }
}
