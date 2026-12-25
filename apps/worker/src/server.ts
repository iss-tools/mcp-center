import crypto from 'node:crypto'
import http from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import { RelayRoom, type ForwardResult } from './room.js'

const CHANNEL_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
/** 出口 id 与中心的地址段同一套规则；空串表示默认出口。 */
const ENDPOINT_PATTERN = /^[a-z][a-z0-9-]{1,31}$/
const MAX_BODY_BYTES = 4 * 1024 * 1024
/** Upper bound on channels kept in memory; idle rooms are reaped below. */
const MAX_ROOMS = 500
const ROOM_IDLE_MS = 30 * 60_000
const REAP_INTERVAL_MS = 60_000

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,HEAD,POST,DELETE,OPTIONS',
  'access-control-allow-headers':
    'content-type,authorization,x-api-key,x-center-channel,x-bridge-channel,mcp-session-id,mcp-protocol-version,accept,last-event-id,range,x-file-name',
  'access-control-expose-headers': 'mcp-session-id,www-authenticate,content-range,accept-ranges,content-disposition'
}

export interface RelayServerOptions {
  port?: number
  host?: string
  log?: (line: string) => void
  /** Optional explicit daemon secret; defaults to process.env.RELAY_DAEMON_SECRET. */
  daemonSecret?: string
}

export interface RelayServer {
  url: string
  port: number
  host: string
  rooms: Map<string, RelayRoom>
  close: () => Promise<void>
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function extractBearer(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw) return ''
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim())
  return match ? match[1] : ''
}

function json(
  res: http.ServerResponse,
  status: number,
  data: unknown,
  extraHeaders: Record<string, string> = {}
): void {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...CORS,
    ...extraHeaders
  })
  res.end(body)
}

const ALLOWED_OAUTH_PATHS = new Set([
  '/oauth/register',
  '/oauth/authorize',
  '/oauth/authorize/status',
  '/oauth/token',
  '/oauth/revoke'
])

interface OAuthRouteMatch {
  channel?: string
  pathPrefix: string
  forwardPath: string
}

function parseOAuthRoute(url: URL): OAuthRouteMatch | null {
  const { pathname, search } = url

  // RFC 9728 channel-scoped: /.well-known/oauth-protected-resource/c/<channel>[/mcp]
  const prScoped = /^\/.well-known\/oauth-protected-resource\/c\/([A-Za-z0-9_-]{8,64})(\/.*)?$/.exec(pathname)
  if (prScoped) {
    const channel = prScoped[1]!
    const suffix = prScoped[2] ?? ''
    return {
      channel,
      pathPrefix: `/c/${channel}`,
      forwardPath: `/.well-known/oauth-protected-resource${suffix}${search}`
    }
  }

  // RFC 8414 channel-scoped: /.well-known/oauth-authorization-server/c/<channel> 或 /c/<channel>/.well-known/oauth-authorization-server
  const asScopedA = /^\/.well-known\/oauth-authorization-server\/c\/([A-Za-z0-9_-]{8,64})\/?$/.exec(pathname)
  const asScopedB = /^\/c\/([A-Za-z0-9_-]{8,64})\/.well-known\/oauth-authorization-server\/?$/.exec(pathname)
  const asChannel = asScopedA?.[1] ?? asScopedB?.[1]
  if (asChannel) {
    return {
      channel: asChannel,
      pathPrefix: `/c/${asChannel}`,
      forwardPath: '/.well-known/oauth-authorization-server'
    }
  }

  // Channel-scoped OAuth endpoints: /c/<channel>/oauth/<endpoint>
  const oauthScoped = /^\/c\/([A-Za-z0-9_-]{8,64})(\/oauth\/[a-z/]+)$/.exec(pathname)
  if (oauthScoped && ALLOWED_OAUTH_PATHS.has(oauthScoped[2]!)) {
    const channel = oauthScoped[1]!
    return {
      channel,
      pathPrefix: `/c/${channel}`,
      forwardPath: `${oauthScoped[2]!}${search}`
    }
  }

  // Root fallback (single-room relay or ?channel=): /.well-known/oauth-* & /oauth/*
  const isProtectedResource =
    pathname === '/.well-known/oauth-protected-resource' ||
    pathname.startsWith('/.well-known/oauth-protected-resource/')
  if (
    isProtectedResource ||
    pathname === '/.well-known/oauth-authorization-server' ||
    ALLOWED_OAUTH_PATHS.has(pathname)
  ) {
    const qChannel = url.searchParams.get('channel') ?? undefined
    const validChannel = qChannel && CHANNEL_PATTERN.test(qChannel) ? qChannel : undefined
    return {
      channel: validChannel,
      pathPrefix: isProtectedResource && validChannel ? `/c/${validChannel}` : '',
      forwardPath: `${pathname}${search}`
    }
  }

  return null
}

function parseFileRoute(url: URL): { channel?: string; forwardPath: string } | null {
  const { pathname, search } = url
  const scoped = /^\/c\/([A-Za-z0-9_-]{8,64})(\/files\/[a-f0-9]{16,32})$/.exec(pathname)
  if (scoped) {
    return {
      channel: scoped[1]!,
      forwardPath: `${scoped[2]!}${search}`
    }
  }
  const direct = /^\/files\/[a-f0-9]{16,32}$/.exec(pathname)
  if (direct) {
    const qChannel = url.searchParams.get('channel') ?? undefined
    const validChannel = qChannel && CHANNEL_PATTERN.test(qChannel) ? qChannel : undefined
    return {
      channel: validChannel,
      forwardPath: `${pathname}${search}`
    }
  }
  return null
}

function parseApiFilesRoute(url: URL): { channel?: string; forwardPath: string } | null {
  const { pathname, search } = url
  const scoped = /^\/c\/([A-Za-z0-9_-]{8,64})(\/api\/v1\/files(?:\/[a-f0-9]{16,32})?)$/.exec(pathname)
  if (scoped) {
    return {
      channel: scoped[1]!,
      forwardPath: `${scoped[2]!}${search}`
    }
  }
  const direct = /^\/api\/v1\/files(?:\/[a-f0-9]{16,32})?$/.exec(pathname)
  if (direct) {
    const qChannel = url.searchParams.get('channel') ?? undefined
    const validChannel = qChannel && CHANNEL_PATTERN.test(qChannel) ? qChannel : undefined
    return {
      channel: validChannel,
      forwardPath: `${pathname}${search}`
    }
  }
  return null
}

async function readBuffer(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > maxBytes) throw new Error('请求体过大')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function resolvePublicOrigin(req: http.IncomingMessage, fallbackHost: string, fallbackPort: number): string {
  const fwdProto = String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    ?.trim()
    .toLowerCase()
  let proto = fwdProto === 'https' || fwdProto === 'http' ? fwdProto : ''
  if (!proto && typeof req.headers['cf-visitor'] === 'string') {
    try {
      const parsed = JSON.parse(req.headers['cf-visitor']) as { scheme?: string }
      if (parsed.scheme === 'https' || parsed.scheme === 'http') proto = parsed.scheme
    } catch {
      // ignore
    }
  }
  if (!proto) proto = 'http'
  const rawHost =
    String(req.headers['x-forwarded-host'] ?? '')
      .split(',')[0]
      ?.trim() ||
    String(req.headers.host ?? '').trim() ||
    `${fallbackHost}:${fallbackPort}`
  return `${proto}://${rawHost}`
}

function rpcError(res: http.ServerResponse, id: unknown, code: number, message: string): void {
  json(res, 200, { jsonrpc: '2.0', id: id ?? null, error: { code, message } })
}

async function readText(req: http.IncomingMessage): Promise<string> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const text = (await readText(req)).trim()
  if (!text) return undefined
  return JSON.parse(text)
}

function page(port: number): string {
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><title>MCP Center Relay (local)</title>
<style>body{font-family:ui-sans-serif,system-ui;max-width:760px;margin:64px auto;padding:0 24px;line-height:1.7;color:#0f172a}code{background:#f1f5f9;padding:2px 8px;border-radius:6px;font-size:.9em}pre{background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px;overflow:auto}</style>
<h1>MCP Center Relay</h1>
<p>这是运行在你本机的中继服务，监听 <code>127.0.0.1:${port}</code>，只负责把 HTTP JSON-RPC 请求转发给本机的 mcp-center。</p>
<p>想让网页版 AI 访问，用 <code>npm run tunnel</code> 启动 Cloudflare Tunnel，会把本机中继映射到一个公网 HTTPS 域名，并自动写回中心配置。</p>
<pre>MCP 端点   POST /mcp?channel=&lt;token&gt;
本地连接   GET  /ws?channel=&lt;token&gt;
状态查询   GET  /status?channel=&lt;token&gt;
健康检查   GET  /health</pre>
<p>channel 同时是访问凭证，请勿公开分享。</p>
</body></html>`
}

export async function startRelayServer(options: RelayServerOptions = {}): Promise<RelayServer> {
  const host = options.host ?? '127.0.0.1'
  const port = options.port ?? 8787
  const log = options.log ?? (() => undefined)
  const rooms = new Map<string, RelayRoom>()

  /** Existing room only — read-only endpoints must not create channels. */
  const existingRoom = (channel: string): RelayRoom | undefined => rooms.get(channel)

  const roomFor = (channel: string): RelayRoom | undefined => {
    const room = rooms.get(channel)
    if (room) return room
    if (rooms.size >= MAX_ROOMS) {
      log(`频道数已达上限 ${MAX_ROOMS}，拒绝创建新频道`)
      return undefined
    }
    const created = new RelayRoom(channel)
    rooms.set(channel, created)
    log(`新频道 ${channel.slice(0, 6)}… 就绪`)
    return created
  }

  // A channel is only a routing key: rooms with no daemon and no traffic are
  // pure memory. Sweep them instead of keeping every channel ever requested.
  const reaper = setInterval(() => {
    let removed = 0
    for (const [channel, room] of rooms) {
      if (room.connected || room.pendingCount > 0) continue
      if (room.idleMs < ROOM_IDLE_MS) continue
      room.close()
      rooms.delete(channel)
      removed += 1
    }
    if (removed > 0) log(`回收 ${removed} 个空闲频道`)
  }, REAP_INTERVAL_MS)
  reaper.unref()

  let actualPort = port

  const server = http.createServer(async (req, res) => {
    let url: URL
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${actualPort}`}`)
    } catch {
      json(res, 400, { error: '非法的请求地址' })
      return
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS)
      res.end()
      return
    }

    if (url.pathname === '/health') {
      const connected = [...rooms.values()].filter((room) => room.connected).length
      json(res, 200, {
        ok: true,
        service: 'mcp-center-relay',
        local: true,
        host,
        port: actualPort,
        channels: rooms.size,
        connected,
        time: new Date().toISOString()
      })
      return
    }

    if (url.pathname === '/') {
      const html = page(actualPort)
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...CORS })
      res.end(html)
      return
    }

    if (url.pathname === '/status') {
      const channel =
        url.searchParams.get('channel') ??
        String(req.headers['x-center-channel'] ?? req.headers['x-bridge-channel'] ?? '')
      if (!CHANNEL_PATTERN.test(channel)) {
        json(res, 400, { error: '缺少或非法的 channel 参数' })
        return
      }
      const room = existingRoom(channel)
      if (room) {
        json(res, 200, room.status())
        return
      }
      json(res, 404, { channel: `${channel.slice(0, 6)}…`, connected: false, error: '该频道还没有中心连接过' })
      return
    }

    if (url.pathname === '/ws') {
      res.writeHead(426, { 'content-type': 'text/plain; charset=utf-8', ...CORS })
      res.end('Expected WebSocket upgrade')
      return
    }

    const publicOrigin = resolvePublicOrigin(req, host, actualPort)

    const oauthMatch = parseOAuthRoute(url)
    if (oauthMatch) {
      let targetRoom: RelayRoom | undefined
      if (oauthMatch.channel) {
        targetRoom = existingRoom(oauthMatch.channel)
      } else {
        const connectedRooms = [...rooms.values()].filter((item) => item.connected)
        if (connectedRooms.length === 1) {
          targetRoom = connectedRooms[0]
        } else if (connectedRooms.length > 1) {
          json(res, 400, { error: '中继当前连接了多个频道，请通过带频道前缀的 OAuth 地址访问' })
          return
        }
      }
      if (!targetRoom || !targetRoom.connected) {
        json(res, 503, { error: 'mcp-center 未连接，无法处理 OAuth 请求' })
        return
      }
      let rawBody: string | undefined
      if (req.method === 'POST') {
        try {
          rawBody = await readText(req)
        } catch {
          json(res, 413, { error: '请求体过大' })
          return
        }
      }
      const forwardHeaders: Record<string, string> = {}
      if (typeof req.headers['content-type'] === 'string') forwardHeaders['content-type'] = req.headers['content-type']
      if (typeof req.headers.accept === 'string') forwardHeaders.accept = req.headers.accept
      const oauthRes = await targetRoom.forwardHttp({
        method: req.method ?? 'GET',
        path: oauthMatch.forwardPath,
        headers: forwardHeaders,
        body: rawBody,
        publicOrigin,
        pathPrefix: oauthMatch.pathPrefix
      })
      const outBody = oauthRes.body ?? ''
      res.writeHead(oauthRes.status, {
        ...CORS,
        ...(oauthRes.headers ?? {}),
        'content-length': Buffer.byteLength(outBody)
      })
      res.end(outBody)
      return
    }

    const fileMatch = parseFileRoute(url)
    if (fileMatch) {
      let targetRoom: RelayRoom | undefined
      if (fileMatch.channel) {
        targetRoom = existingRoom(fileMatch.channel)
      } else {
        const connectedRooms = [...rooms.values()].filter((item) => item.connected)
        if (connectedRooms.length === 1) {
          targetRoom = connectedRooms[0]
        } else if (connectedRooms.length > 1) {
          json(res, 400, { error: '中继当前连接了多个频道，请通过带频道前缀的 /c/<channel>/files/<id> 访问' })
          return
        }
      }
      if (!targetRoom || !targetRoom.connected) {
        json(res, 503, { error: 'mcp-center 未连接，无法下载临时文件' })
        return
      }
      const forwardHeaders: Record<string, string> = {}
      if (typeof req.headers.range === 'string') forwardHeaders.range = req.headers.range
      const fileRes = await targetRoom.forwardHttp({
        method: req.method ?? 'GET',
        path: fileMatch.forwardPath,
        headers: forwardHeaders,
        publicOrigin
      })
      const rawBuf = fileRes.isBase64
        ? Buffer.from(fileRes.body ?? '', 'base64')
        : Buffer.from(fileRes.body ?? '', 'utf8')
      const outHeaders: Record<string, string | number> = {
        ...CORS,
        ...(fileRes.headers ?? {})
      }
      if (req.method !== 'HEAD') {
        outHeaders['content-length'] = rawBuf.byteLength
      }
      res.writeHead(fileRes.status, outHeaders)
      res.end(req.method === 'HEAD' ? undefined : rawBuf)
      return
    }

    const apiFilesMatch = parseApiFilesRoute(url)
    if (apiFilesMatch) {
      if (req.method !== 'GET' && req.method !== 'POST') {
        json(res, 405, { error: '文件接口仅支持 GET 或 POST' }, { allow: 'GET, POST, OPTIONS' })
        return
      }
      let targetRoom: RelayRoom | undefined
      if (apiFilesMatch.channel) {
        targetRoom = existingRoom(apiFilesMatch.channel)
      } else {
        const connectedRooms = [...rooms.values()].filter((item) => item.connected)
        if (connectedRooms.length === 1) {
          targetRoom = connectedRooms[0]
        } else if (connectedRooms.length > 1) {
          json(res, 400, { error: '中继当前连接了多个频道，请通过带频道前缀的 /c/<channel>/api/v1/files 访问' })
          return
        }
      }
      if (!targetRoom || !targetRoom.connected) {
        json(res, 503, { error: 'mcp-center 未连接，无法处理文件接口请求' })
        return
      }
      let rawBody: string | undefined
      let isBase64 = false
      if (req.method === 'POST') {
        const maxRelayUploadBytes = 2_800_000
        try {
          const buf = await readBuffer(req, maxRelayUploadBytes)
          rawBody = buf.toString('base64')
          isBase64 = true
        } catch {
          json(res, 413, { ok: false, error: { code: 'PAYLOAD_TOO_LARGE', message: '中继上传上限约 2.6 MB' } })
          return
        }
      }
      const forwardHeaders: Record<string, string> = {}
      for (const name of ['authorization', 'x-api-key', 'content-type', 'x-file-name'] as const) {
        const value = req.headers[name]
        if (typeof value === 'string') forwardHeaders[name] = value
      }
      const apiRes = await targetRoom.forwardHttp({
        method: req.method ?? 'GET',
        path: apiFilesMatch.forwardPath,
        headers: forwardHeaders,
        body: rawBody,
        isBase64,
        publicOrigin
      })
      const outBody = apiRes.isBase64
        ? Buffer.from(apiRes.body ?? '', 'base64')
        : Buffer.from(apiRes.body ?? '', 'utf8')
      res.writeHead(apiRes.status, {
        ...CORS,
        ...(apiRes.headers ?? {}),
        'content-length': outBody.byteLength
      })
      res.end(outBody)
      return
    }

    if (url.pathname !== '/mcp') {
      json(res, 404, { error: 'not found' })
      return
    }

    const channel =
      url.searchParams.get('channel') ??
      String(req.headers['x-center-channel'] ?? req.headers['x-bridge-channel'] ?? '')
    if (!CHANNEL_PATTERN.test(channel)) {
      rpcError(res, null, -32600, '缺少或非法的 channel 参数')
      return
    }

    // `?endpoint=` 指定这个地址要落到哪个出口；不传就是默认出口。
    const endpoint = url.searchParams.get('endpoint') ?? ''
    if (endpoint && !ENDPOINT_PATTERN.test(endpoint)) {
      rpcError(res, null, -32600, `非法的 endpoint 参数：${endpoint}`)
      return
    }

    if (req.method === 'DELETE') {
      res.writeHead(204, CORS)
      res.end()
      return
    }

    if (req.method !== 'POST') {
      // Browsers open this URL with GET and then report "HTTP ERROR 405", which
      // looks like a broken tunnel. Say what actually happened instead.
      const acceptsHtml = String(req.headers.accept ?? '').includes('text/html')
      if (acceptsHtml) {
        res.writeHead(405, { ...CORS, allow: 'POST, DELETE, OPTIONS', 'content-type': 'text/html; charset=utf-8' })
        res.end(
          [
            '<!doctype html><meta charset="utf-8"><title>405 · 这是 MCP 端点，只接受 POST</title>',
            '<body style="font-family:system-ui,sans-serif;max-width:620px;margin:12vh auto;padding:0 24px;line-height:1.8;color:#18181b">',
            '<h1 style="font-size:20px">这个地址是 MCP 端点，只接受 POST</h1>',
            '<p>你用浏览器直接打开（GET 请求），所以返回 405。<b>这不代表隧道不通</b>——恰恰说明链路已经打通。</p>',
            '<p>把这个地址填进支持 MCP 的客户端即可。自检可以这样：</p>',
            '<pre style="background:#f4f4f5;padding:12px;border-radius:8px;overflow:auto;font-size:12px">',
            'curl -s -X POST \'&lt;你的地址&gt;\' \\\n  -H \'content-type: application/json\' \\\n  -d \'{"jsonrpc":"2.0","id":1,"method":"tools/list"}\'',
            '</pre>',
            '<p>返回 JSON 就是正常；返回 530 才是隧道没连上 Cloudflare 边缘。</p>',
            '</body>'
          ].join('\n')
        )
        return
      }
      json(
        res,
        405,
        { error: 'MCP 端点只接受 JSON-RPC POST；用浏览器直接打开（GET）会返回 405，不代表隧道不通' },
        { allow: 'POST, DELETE, OPTIONS' }
      )
      return
    }

    let body: unknown
    try {
      body = await readJson(req)
    } catch {
      rpcError(res, null, -32700, '请求体不是合法 JSON')
      return
    }

    const message = body as { id?: string | number; method?: string } | undefined
    if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
      rpcError(res, message?.id, -32600, '不是合法的 JSON-RPC 请求')
      return
    }

    const room = roomFor(channel)
    if (!room) {
      rpcError(res, message.id, -32002, `本机中继的频道数已达上限（${MAX_ROOMS}），请重启中继或复用已有频道`)
      return
    }

    const authorization = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined
    const apiKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : undefined
    const authHeaders = authorization || apiKey ? { authorization, 'x-api-key': apiKey } : undefined
    const result: ForwardResult = await room.forward(message, endpoint, authHeaders, publicOrigin)

    // A request for a channel that never had a daemon leaves an empty room
    // behind; drop it immediately instead of waiting for the reaper.
    if (result.status === 503 && !room.connected && !room.everConnected) {
      rooms.delete(channel)
    }

    if (result.status === 202) {
      res.writeHead(202, CORS)
      res.end()
      return
    }

    if (result.status === 401 || result.status === 403) {
      json(res, result.status, result.body ?? { error: '鉴权失败' }, result.headers)
      return
    }

    if (result.status !== 200) {
      const detail = (result.body as { error?: string } | undefined)?.error
      rpcError(res, message.id, -32001, detail || 'mcp-center 未连接或响应超时')
      return
    }

    json(res, 200, result.body)
  })

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES })

  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${host}:${actualPort}`}`)
    } catch {
      socket.destroy()
      return
    }

    const configuredSecret = (options.daemonSecret ?? process.env.RELAY_DAEMON_SECRET ?? '').trim()
    const providedSecret = String(req.headers['x-center-daemon-secret'] ?? '')
    const viaProxy = Boolean(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'])

    if (configuredSecret) {
      if (!safeEqual(providedSecret, configuredSecret)) {
        socket.destroy()
        return
      }
    } else if (viaProxy) {
      socket.destroy()
      return
    }

    const channel =
      url.searchParams.get('channel') ||
      extractBearer(req.headers.authorization) ||
      String(req.headers['x-center-channel'] ?? req.headers['x-bridge-channel'] ?? '')

    if (url.pathname !== '/ws' || !CHANNEL_PATTERN.test(channel)) {
      socket.destroy()
      return
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const raw = req.headers['x-center-workspace'] ?? req.headers['x-bridge-workspace']
      let workspace: string
      try {
        workspace = raw ? decodeURIComponent(String(raw)) : ''
      } catch {
        workspace = ''
      }
      const room = roomFor(channel)
      if (!room) {
        socket.destroy()
        log(`频道数已达上限 ${MAX_ROOMS}，拒绝新的中心连接`)
        return
      }
      room.attach(ws, workspace)
      log(`中心已连接（频道 ${channel.slice(0, 6)}…）`)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address()
  actualPort = typeof address === 'object' && address ? address.port : port

  return {
    url: `http://${host}:${actualPort}`,
    port: actualPort,
    host,
    rooms,
    close: async () => {
      clearInterval(reaper)
      for (const client of wss.clients) client.terminate()
      wss.close()
      for (const room of rooms.values()) room.close()
      rooms.clear()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    }
  }
}
