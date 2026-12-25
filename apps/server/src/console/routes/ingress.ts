import type { McpProbeInput, McpProbeResult } from '@iss-ai/mcp-center-shared'
import { isValidTunnelHostname, isValidTunnelName } from '../../ingress/tunnel.js'
import { proxyFetch } from '../../proxied-fetch.js'
import { HttpError, readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

const PROBE_TIMEOUT_MS = 8_000
const MCP_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream'
}

interface JsonRpcBody {
  result?: { tools?: unknown[] }
  error?: { code?: number; message?: string }
}

function parseRpcPayload(text: string): JsonRpcBody | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed) as JsonRpcBody
    } catch {
      return null
    }
  }
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (!payload.startsWith('{')) continue
    try {
      return JSON.parse(payload) as JsonRpcBody
    } catch {
      // continue scanning SSE frames
    }
  }
  return null
}

function isCenterAuthChallenge(res: { status: number; headers: { get(name: string): string | null } }): boolean {
  return res.status === 401 && (res.headers.get('www-authenticate') ?? '').includes('realm="mcp-center"')
}

async function probeLocalEndpoint(url: string, fallbackToolCount?: number): Promise<McpProbeResult> {
  const started = Date.now()
  let sessionId: string | null = null
  try {
    const initRes = await fetch(url, {
      method: 'POST',
      headers: MCP_HEADERS,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'mcp-center-probe', version: '1.0.0' }
        }
      }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    if (isCenterAuthChallenge(initRes)) {
      return {
        ok: true,
        url,
        status: 401,
        durationMs: Date.now() - started,
        toolCount: fallbackToolCount
      }
    }
    if (!initRes.ok) {
      const detail = (await initRes.text()).trim().slice(0, 160)
      return {
        ok: false,
        url,
        status: initRes.status,
        durationMs: Date.now() - started,
        error: detail || `HTTP ${initRes.status}`
      }
    }
    sessionId = initRes.headers.get('mcp-session-id')
    const listRes = await fetch(url, {
      method: 'POST',
      headers: sessionId ? { ...MCP_HEADERS, 'mcp-session-id': sessionId } : MCP_HEADERS,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    const text = await listRes.text()
    const durationMs = Date.now() - started
    if (!listRes.ok) {
      return {
        ok: false,
        url,
        status: listRes.status,
        durationMs,
        error: text.trim().slice(0, 160) || `HTTP ${listRes.status}`
      }
    }
    const rpc = parseRpcPayload(text)
    if (!rpc) {
      return {
        ok: false,
        url,
        status: listRes.status,
        durationMs,
        error: text.trim().slice(0, 160) || 'Invalid MCP response'
      }
    }
    if (rpc.error) {
      return {
        ok: false,
        url,
        status: listRes.status,
        durationMs,
        error: rpc.error.message || `JSON-RPC error (${rpc.error.code ?? 'unknown'})`
      }
    }
    const toolCount = Array.isArray(rpc.result?.tools) ? rpc.result.tools.length : undefined
    return { ok: true, url, status: listRes.status, durationMs, toolCount }
  } catch (error) {
    return {
      ok: false,
      url,
      durationMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    if (sessionId) {
      void fetch(url, {
        method: 'DELETE',
        headers: { 'mcp-session-id': sessionId },
        signal: AbortSignal.timeout(2_000)
      }).catch(() => undefined)
    }
  }
}

async function probeRelayEndpoint(url: string, useProxy: boolean, fallbackToolCount?: number): Promise<McpProbeResult> {
  const started = Date.now()
  try {
    const fetcher = useProxy ? proxyFetch : fetch
    const res = await fetcher(url, {
      method: 'POST',
      headers: MCP_HEADERS,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    const durationMs = Date.now() - started
    if (isCenterAuthChallenge(res)) {
      return {
        ok: true,
        url,
        status: 401,
        durationMs,
        toolCount: fallbackToolCount
      }
    }
    const text = await res.text()
    if (res.status < 200 || res.status >= 300) {
      return {
        ok: false,
        url,
        status: res.status,
        durationMs,
        error: text.trim().slice(0, 160) || `HTTP ${res.status}`
      }
    }
    const rpc = parseRpcPayload(text)
    if (!rpc) {
      return {
        ok: false,
        url,
        status: res.status,
        durationMs,
        error: text.trim().slice(0, 160) || 'Invalid MCP response'
      }
    }
    if (rpc.error) {
      return {
        ok: false,
        url,
        status: res.status,
        durationMs,
        error: rpc.error.message || `JSON-RPC error (${rpc.error.code ?? 'unknown'})`
      }
    }
    const toolCount = Array.isArray(rpc.result?.tools) ? rpc.result.tools.length : undefined
    return { ok: true, url, status: res.status, durationMs, toolCount }
  } catch (error) {
    return {
      ok: false,
      url,
      durationMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export function registerIngressRoutes(router: ApiRouter): void {
  router.add('POST', '/api/ingress/auth/login', async ({ runtime, deps, send }) => {
    // 控制台自己拉起 cloudflared tunnel login，等日志里的授权地址回传。
    // 浏览器那一下仍要人来点（Cloudflare 账号授权无法脚本化），但不需要再开终端。
    try {
      const status = await deps.ingress.startAuthLogin()
      runtime.logger.log({
        level: status.state === 'failed' ? 'warn' : 'info',
        tool: 'system',
        operation: 'execute',
        message:
          status.state === 'done'
            ? 'Cloudflare 授权已就绪'
            : status.state === 'pending'
              ? `等待 Cloudflare 授权：${status.url ?? '未拿到授权地址'}`
              : `Cloudflare 授权失败：${status.error ?? '未知原因'}`
      })
      send(status.state === 'failed' ? 500 : 200, { ok: status.state !== 'failed', authLogin: status })
    } catch (error) {
      send(500, { error: error instanceof Error ? error.message : String(error) })
    }
  })

  router.add('POST', '/api/ingress/tunnel/start', async ({ req, runtime, relay, deps, send }) => {
    const body = await readJsonBody<{ hostname?: unknown; kind?: 'quick' | 'named' }>(req)
    const kind = body.kind === 'quick' || body.kind === 'named' ? body.kind : undefined

    let hostname: string | undefined
    if (body.hostname !== undefined && body.hostname !== null) {
      if (typeof body.hostname !== 'string') {
        throw new HttpError(400, 'hostname 必须是字符串')
      }
      const trimmed = body.hostname.trim()
      if (trimmed) {
        if (!isValidTunnelHostname(trimmed)) {
          throw new HttpError(400, `非法的域名（hostname）：${trimmed.slice(0, 80)}`)
        }
        hostname = trimmed
      }
    }

    if (kind !== 'quick') {
      const configuredName = runtime.config.ingress.tunnelName?.trim()
      if (configuredName && !isValidTunnelName(configuredName)) {
        throw new HttpError(400, `非法的隧道名称（tunnelName）：${configuredName.slice(0, 80)}`)
      }
      const fallbackHostname =
        !hostname && runtime.config.ingress.mode === 'cloudflare-named'
          ? runtime.config.ingress.hostname?.trim()
          : undefined
      if (fallbackHostname && !isValidTunnelHostname(fallbackHostname)) {
        throw new HttpError(400, `配置中的域名（hostname）不合法：${fallbackHostname.slice(0, 80)}`)
      }
    }

    // 隧道建好但执行端没连上中继就没有意义，一键申请时顺手连上。
    if (!relay.connected && !relay.active) relay.connect()
    // cloudflared usually answers in a few seconds, but can take longer:
    // return right away and stream progress through the status event.
    // No hostname = quick tunnel; a hostname = named tunnel on that domain.
    void deps.ingress.start(hostname, kind)
    send(202, { ok: true, ingress: deps.ingress.get() })
  })

  router.add('POST', '/api/ingress/tunnel/stop', ({ runtime, deps, send }) => {
    deps.ingress.stop()
    send(200, { ok: true, ingress: deps.ingress.get(), config: runtime.config })
  })

  router.add('POST', '/api/ingress/custom', async ({ req, runtime, relay, deps, send }) => {
    const body = await readJsonBody<{ origin?: string; useAsRelay?: boolean }>(req)
    try {
      const result = deps.ingress.applyCustom(String(body.origin ?? ''), Boolean(body.useAsRelay))
      if (result.relayUrlChanged) {
        deps.localRelay.syncFromConfig()
        if (relay.connected || relay.active) relay.reconnect()
      }
      send(200, { ok: true, ...result, config: runtime.config, ingress: deps.ingress.get() })
    } catch (error) {
      send(400, { error: error instanceof Error ? error.message : String(error) })
    }
  })

  router.add('POST', '/api/ingress/local', ({ runtime, deps, send }) => {
    deps.ingress.clear()
    send(200, { ok: true, ingress: deps.ingress.get(), config: runtime.config })
  })

  router.add('POST', '/api/ingress/test', async ({ req, runtime, deps, send }) => {
    const body = await readJsonBody<McpProbeInput>(req)
    const mode = body.mode === 'local' ? 'local' : 'relay'
    const requestedId = typeof body.endpointId === 'string' && body.endpointId.trim() ? body.endpointId.trim() : ''

    if (mode === 'local') {
      const targetEndpoint =
        (requestedId ? runtime.endpointById(requestedId) : undefined) ??
        runtime.endpointById('all') ??
        runtime.allEndpoints().find((item) => item.enabled) ??
        runtime.allEndpoints()[0]
      if (!targetEndpoint) {
        send(200, { ok: false, url: '', durationMs: 0, error: '没有可用的本地出口' } satisfies McpProbeResult)
        return
      }
      const url = `${runtime.localApi.replace(/\/+$/, '')}/mcp/${encodeURIComponent(targetEndpoint.id)}`
      const localCount = runtime.gateway.listTools(runtime.viewFor(targetEndpoint)).length
      send(200, await probeLocalEndpoint(url, localCount))
      return
    }

    const ingress = deps.ingress.get()
    const isPublic = ingress.state === 'running' && Boolean(ingress.publicOrigin)
    const baseOrigin = (isPublic ? ingress.publicOrigin : runtime.config.relayUrl).replace(/\/+$/, '')
    if (!baseOrigin) {
      send(200, { ok: false, url: '', durationMs: 0, error: '未配置可用的中继或公网入口' } satisfies McpProbeResult)
      return
    }

    const url = `${baseOrigin}/mcp?channel=${encodeURIComponent(runtime.config.channel)}${requestedId ? `&endpoint=${encodeURIComponent(requestedId)}` : ''}`
    const relayView = requestedId ? runtime.viewOf(requestedId) : undefined
    const relayCount = runtime.gateway.listTools(relayView).length

    send(200, await probeRelayEndpoint(url, isPublic, relayCount))
  })
}
