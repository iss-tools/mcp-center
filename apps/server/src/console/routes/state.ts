import { clampLimit, decodePathParam, readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

export function registerStateRoutes(router: ApiRouter): void {
  router.add('GET', '/api/health', ({ runtime, send }) => {
    send(200, { ok: true, version: runtime.version })
  })

  router.add('GET', '/api/state', ({ runtime, send }) => {
    send(200, runtime.snapshot())
  })

  router.add('GET', '/api/logs', ({ runtime, url, send }) => {
    const limit = clampLimit(url.searchParams.get('limit'), 200, 1, 2000)
    send(200, { logs: runtime.logger.recent(limit) })
  })

  router.add('GET', '/api/commands', ({ runtime, url, send }) => {
    const date = url.searchParams.get('date') ?? undefined
    const limit = clampLimit(url.searchParams.get('limit'), 200, 1, 2000)
    send(200, {
      dates: runtime.commandHistory.dates(),
      commands: runtime.commandHistory.list({ date, limit })
    })
  })

  router.add('DELETE', '/api/logs', ({ runtime, send }) => {
    runtime.logger.clear()
    send(200, { ok: true })
  })

  router.add('GET', '/api/approvals', ({ runtime, send }) => {
    send(200, { pending: runtime.approvals.pendingList(), history: runtime.approvals.historyList(30) })
  })

  router.add('POST', /^\/api\/approvals\/([^/]+)$/, async ({ req, runtime, send }, match) => {
    const body = await readJsonBody<{
      decision?: string
      grantRoot?: { scope?: string; path?: string }
    }>(req)
    const decision = body.decision === 'allow' ? true : body.decision === 'deny' ? false : null
    if (decision === null) {
      send(400, { error: 'decision 必须是 allow 或 deny' })
      return
    }
    const grantRoot =
      decision && (body.grantRoot?.scope === 'session' || body.grantRoot?.scope === 'permanent')
        ? { scope: body.grantRoot.scope as 'session' | 'permanent', path: body.grantRoot.path }
        : undefined
    const id = decodePathParam(match?.[1], '审批 ID')
    const result = runtime.resolveApproval(id, decision, grantRoot)
    if (!result) {
      send(404, { error: '审批请求不存在或已处理' })
      return
    }
    send(200, { ok: true, approval: result })
  })
}
