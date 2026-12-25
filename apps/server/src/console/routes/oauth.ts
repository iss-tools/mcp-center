import { normalizeApiKeyScopes, type ApiKeyScope, type ServerToolFilter } from '@iss-ai/mcp-center-shared'
import { decodePathParam, readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

function parseToolsFilter(raw: unknown): ServerToolFilter | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const candidate = raw as { allow?: unknown; deny?: unknown }
  const allow = Array.isArray(candidate.allow)
    ? candidate.allow.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    : []
  const deny = Array.isArray(candidate.deny)
    ? candidate.deny.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    : []
  if (allow.length === 0 && deny.length === 0) return undefined
  return { ...(allow.length ? { allow } : {}), ...(deny.length ? { deny } : {}) }
}

/** 控制台 OAuth 授权管理路由（查看/编辑/吊销已授权客户端、处理待审批授权）。 */
export function registerOAuthRoutes(router: ApiRouter): void {
  router.add('GET', '/api/oauth/grants', ({ oauth, send }) => {
    send(200, { grants: oauth ? oauth.listGrants() : [] })
  })

  router.add('PUT', /^\/api\/oauth\/grants\/([^/]+)$/, async ({ req, oauth, send }, match) => {
    const id = decodePathParam(match?.[1], 'OAuth Grant ID')
    const body = await readJsonBody<{
      scopes?: unknown
      endpoints?: unknown
      tools?: unknown
    }>(req)
    const patch: { scopes?: ApiKeyScope[]; endpoints?: string[] | null; tools?: ServerToolFilter | null } = {}
    if (Array.isArray(body?.scopes)) {
      patch.scopes = normalizeApiKeyScopes(body.scopes, ['read', 'invoke'])
    }
    if (body?.endpoints === null) {
      patch.endpoints = null
    } else if (Array.isArray(body?.endpoints)) {
      patch.endpoints = body.endpoints.filter(
        (item): item is string => typeof item === 'string' && Boolean(item.trim())
      )
    }
    if (body?.tools === null) {
      patch.tools = null
    } else if (body?.tools !== undefined) {
      patch.tools = parseToolsFilter(body.tools) ?? null
    }
    const grant = oauth?.updateGrant(id, patch)
    if (!grant) {
      send(404, { error: `OAuth 授权 ${id} 不存在或已吊销` })
      return
    }
    send(200, { ok: true, grant })
  })

  router.add('DELETE', /^\/api\/oauth\/grants\/([^/]+)$/, ({ oauth, send }, match) => {
    const id = decodePathParam(match?.[1], 'OAuth Grant ID')
    if (!oauth || !oauth.revokeGrant(id)) {
      send(404, { error: `OAuth 授权 ${id} 不存在或已吊销` })
      return
    }
    send(200, { ok: true })
  })

  router.add('GET', '/api/oauth/pending', ({ oauth, send }) => {
    send(200, { pending: oauth ? oauth.listPending() : [] })
  })

  router.add('POST', /^\/api\/oauth\/pending\/([^/]+)$/, async ({ req, oauth, send }, match) => {
    const id = decodePathParam(match?.[1], 'Pending OAuth ID')
    const body = await readJsonBody<{
      decision?: unknown
      endpoints?: unknown
      scopes?: unknown
      tools?: unknown
    }>(req)
    const decision = body?.decision === 'approve' ? 'approve' : 'deny'
    const endpoints = Array.isArray(body?.endpoints)
      ? body.endpoints.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      : undefined
    const scopes = Array.isArray(body?.scopes) ? normalizeApiKeyScopes(body.scopes, ['read', 'invoke']) : undefined
    const tools = parseToolsFilter(body?.tools)
    const resolved = oauth?.resolvePending(id, decision, endpoints, { scopes, tools })
    if (!resolved) {
      send(404, { error: '待审批 OAuth 请求不存在或已过期' })
      return
    }
    send(200, { ok: true, redirectUrl: resolved.redirectUrl })
  })
}
