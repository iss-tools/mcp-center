import { decodePathParam, readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

/** 控制台 OAuth 授权管理路由（查看/吊销已授权客户端、处理待审批授权）。 */
export function registerOAuthRoutes(router: ApiRouter): void {
  router.add('GET', '/api/oauth/grants', ({ oauth, send }) => {
    send(200, { grants: oauth ? oauth.listGrants() : [] })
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
    const body = await readJsonBody<{ decision?: unknown; endpoints?: unknown }>(req)
    const decision = body?.decision === 'approve' ? 'approve' : 'deny'
    const endpoints = Array.isArray(body?.endpoints)
      ? body.endpoints.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      : undefined
    const resolved = oauth?.resolvePending(id, decision, endpoints)
    if (!resolved) {
      send(404, { error: '待审批 OAuth 请求不存在或已过期' })
      return
    }
    send(200, { ok: true, redirectUrl: resolved.redirectUrl })
  })
}
