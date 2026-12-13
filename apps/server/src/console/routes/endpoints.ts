import { decodePathParam, readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 分组接口。
 *
 * 分组把几个 MCP 聚到一个地址下（`/mcp/<id>`），是除「每个 MCP 自带出口」之外
 * 唯一的聚合方式。改动会立即落盘，并影响已连接客户端的工具清单（下次 listTools 生效）。
 */
export function registerEndpointRoutes(router: ApiRouter): void {
  router.add('GET', '/api/endpoints', ({ runtime, send }) => {
    // kind 区分「用户建的分组」与「MCP 自带出口」，控制台据此决定能不能编辑 / 删除。
    send(200, { endpoints: runtime.endpointSummaries() })
  })

  router.add('POST', '/api/endpoints', async ({ req, runtime, send }) => {
    const body = await readJsonBody<Record<string, unknown>>(req)
    try {
      const endpoint = runtime.addEndpoint(body)
      send(201, { ok: true, endpoint })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  router.add('PUT', /^\/api\/endpoints\/([^/]+)$/, async ({ req, runtime, send }, match) => {
    const id = decodePathParam(match?.[1], '出口 ID')
    const body = await readJsonBody<Record<string, unknown>>(req)
    try {
      const endpoint = runtime.updateEndpoint(id, body)
      send(200, { ok: true, endpoint })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  router.add('POST', /^\/api\/endpoints\/([^/]+)\/rotate-channel$/, ({ runtime, send }, match) => {
    const id = decodePathParam(match?.[1], '出口 ID')
    try {
      const endpoint = runtime.rotateEndpointChannel(id)
      send(200, { ok: true, endpoint })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  router.add('DELETE', /^\/api\/endpoints\/([^/]+)$/, ({ runtime, send }, match) => {
    const id = decodePathParam(match?.[1], '出口 ID')
    try {
      const endpoint = runtime.removeEndpoint(id)
      send(200, { ok: true, endpoint })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })
}
