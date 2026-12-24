import { decodePathParam, readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 控制台 API Key 管理接口（仅供本机控制台创建/管理对外 `/api/v1/*` 凭证）。
 */
export function registerApiKeyRoutes(router: ApiRouter): void {
  router.add('GET', '/api/api-keys', ({ runtime, send }) => {
    send(200, { apiKeys: runtime.listApiKeys() })
  })

  router.add('POST', '/api/api-keys', async ({ req, runtime, send }) => {
    const body = await readJsonBody<{
      name?: unknown
      scopes?: unknown
      endpoints?: unknown
      tools?: unknown
      expiresAt?: unknown
    }>(req)
    try {
      const created = runtime.createApiKey(body)
      send(201, { ok: true, ...created })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  router.add('PUT', /^\/api\/api-keys\/([^/]+)$/, async ({ req, runtime, send }, match) => {
    const id = decodePathParam(match?.[1], 'API Key ID')
    const body = await readJsonBody<{
      name?: unknown
      scopes?: unknown
      endpoints?: unknown
      tools?: unknown
      expiresAt?: unknown
      enabled?: unknown
    }>(req)
    try {
      const key = runtime.updateApiKey(id, body)
      send(200, { ok: true, key })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  router.add('DELETE', /^\/api\/api-keys\/([^/]+)$/, ({ runtime, send }, match) => {
    const id = decodePathParam(match?.[1], 'API Key ID')
    try {
      const key = runtime.removeApiKey(id)
      send(200, { ok: true, key })
    } catch (error) {
      send(404, { error: messageOf(error) })
    }
  })
}
