import type http from 'node:http'
import type { URL } from 'node:url'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import type { AuthPrincipal } from '@iss-ai/mcp-center-shared'
import type { McpOAuthServer } from './oauth/server.js'

export function extractTokenFromHeaders(headers?: { authorization?: string; 'x-api-key'?: string }): string | null {
  const auth = headers?.authorization
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim())
    if (match?.[1]?.trim()) return match[1].trim()
  }
  const apiKeyHeader = headers?.['x-api-key']
  if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim()) {
    return apiKeyHeader.trim()
  }
  return null
}

/**
 * Extracts a credential token from `Authorization: Bearer <token>`,
 * `X-API-Key: <token>`, or optionally `?token=<token>` (for SSE).
 */
export function extractRequestToken(req: http.IncomingMessage, url?: URL, allowQueryToken = false): string | null {
  const fromHeaders = extractTokenFromHeaders({
    authorization: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
    'x-api-key': typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : undefined
  })
  if (fromHeaders) return fromHeaders
  if (allowQueryToken && url) {
    const queryToken = url.searchParams.get('token')?.trim()
    if (queryToken) return queryToken
  }
  return null
}

/**
 * Resolves a raw token into a unified `AuthPrincipal` shared by `/mcp/<id>`
 * and `/api/v1/*`. Supports both OAuth 2.1 access tokens (`mco_...`) and
 * API Keys (`mc_...`).
 */
export function resolveRequestPrincipal(
  runtime: CenterRuntime,
  oauth: McpOAuthServer | undefined,
  token: string,
  allowOAuth = true
): AuthPrincipal | null {
  if (token.startsWith('mco_')) {
    if (!allowOAuth || !oauth) return null
    return oauth.verifyAccessToken(token)
  }
  const key = runtime.verifyApiKey(token)
  if (!key) return null
  return {
    kind: 'api-key',
    id: key.id,
    name: key.name,
    scopes: key.scopes,
    ...(key.endpoints ? { endpoints: key.endpoints } : {}),
    ...(key.tools ? { tools: key.tools } : {})
  }
}
