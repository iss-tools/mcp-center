import { getSharedTranslator } from '../../translate.js'
import { readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

const MAX_TRANSLATE_ITEMS = 200
const MAX_TRANSLATE_TEXT_LEN = 4_000

function asArguments(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/**
 * 工具调试接口。
 *
 * 两个入口，对应两种视角：
 *
 * - 不带 `endpoint`：按源直调。可以调「没暴露」的工具（`debug`），因为控制台
 *   本来就在本机、等价于操作者本人；刚注册还没打开的 MCP 也需要能验证。
 * - 带 `endpoint`：按出口视图调，和真实客户端走同一套校验（可见性、前缀、
 *   出口过滤），用来复现「客户端为什么看不到 / 调不到这个工具」。
 *
 * 这也顺带成了「用 HTTP 调工具」的正式接口：把同一个 body POST 到这里即可，
 * 不需要先建立 MCP 会话。
 */
export function registerToolRoutes(router: ApiRouter): void {
  router.add('GET', '/api/tools', ({ runtime, url, send }) => {
    const endpointId = (url.searchParams.get('endpoint') ?? '').trim()
    if (!endpointId) {
      send(200, { endpoint: null, tools: runtime.gateway.listTools() })
      return
    }

    const endpoint = runtime.endpointById(endpointId)
    if (!endpoint) {
      send(404, { error: `出口 ${endpointId} 不存在` })
      return
    }
    if (!endpoint.enabled) {
      send(409, { error: `出口 ${endpointId} 已停用` })
      return
    }
    send(200, {
      endpoint: {
        id: endpoint.id,
        name: endpoint.name,
        kind: runtime.endpointKind(endpoint.id),
        naming: endpoint.naming
      },
      tools: runtime.gateway.listTools(runtime.viewFor(endpoint))
    })
  })

  router.add('POST', '/api/tools/translate', async ({ req, send }) => {
    const body = await readJsonBody<{ targetLang?: unknown; texts?: unknown }>(req)
    const targetLang = typeof body.targetLang === 'string' ? body.targetLang.trim() : ''
    if (!targetLang || targetLang.length > 16) {
      send(400, { error: 'targetLang 必填且长度不超过 16' })
      return
    }
    if (!Array.isArray(body.texts)) {
      send(400, { error: 'texts 必须是字符串数组' })
      return
    }
    if (body.texts.length > MAX_TRANSLATE_ITEMS) {
      send(400, { error: `单次最多翻译 ${MAX_TRANSLATE_ITEMS} 条文本` })
      return
    }
    const texts = body.texts.map((item) => (typeof item === 'string' ? item.slice(0, MAX_TRANSLATE_TEXT_LEN) : ''))
    const result = await getSharedTranslator().translate(targetLang, texts)
    send(200, result)
  })

  router.add('POST', '/api/tools/call', async ({ req, runtime, send }) => {
    const body = await readJsonBody<{ endpoint?: string; server?: string; tool?: string; arguments?: unknown }>(
      req,
      30 * 1024 * 1024
    )
    const tool = (body.tool ?? '').trim()
    if (!tool) {
      send(400, { error: 'tool 必填：工具名（出口视角下是客户端看到的名字）' })
      return
    }
    const args = asArguments(body.arguments)
    if (!args) {
      send(400, { error: 'arguments 需要是 JSON 对象' })
      return
    }

    const endpointId = (body.endpoint ?? '').trim()
    const serverId = (body.server ?? '').trim()
    const started = Date.now()

    if (endpointId) {
      const endpoint = runtime.endpointById(endpointId)
      if (!endpoint) {
        send(404, { error: `出口 ${endpointId} 不存在` })
        return
      }
      const result = await runtime.gateway.callTool(tool, args, runtime.viewFor(endpoint))
      send(200, {
        ok: !result.isError,
        target: { endpoint: endpointId, tool },
        durationMs: Date.now() - started,
        result
      })
      return
    }

    if (!serverId) {
      send(400, { error: 'server 或 endpoint 至少要给一个' })
      return
    }
    if (!runtime.registry.get(serverId)) {
      send(404, { error: `MCP ${serverId} 不存在` })
      return
    }

    const qualified = `${serverId}__${tool}`
    const result = await runtime.gateway.callTool(qualified, args, undefined, { debug: true })
    send(200, {
      ok: !result.isError,
      target: { server: serverId, tool, qualified },
      durationMs: Date.now() - started,
      result
    })
  })
}
