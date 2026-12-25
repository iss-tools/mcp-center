import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { URL } from 'node:url'
import { WebSocket, WebSocketServer } from 'ws'
import type { CenterRuntime, RuntimeEvent } from '@iss-ai/mcp-center-core'
import { dispatchApiV1 } from '../api-v1/index.js'
import { McpOAuthServer } from '../oauth/server.js'
import { HttpExits } from '../transports/http-exit.js'
import type { RelayClient } from '../transports/relay-client.js'
import { HttpError } from './body.js'
import { createApiRouter } from './routes/index.js'
import type { ControlDeps } from './router.js'
import { serveStatic } from './static.js'

const VITE_DEV_PORTS = new Set([5173, 5180])
const MAX_WS_BUFFERED_BYTES = 1_048_576

export interface ControlServer {
  url: string
  port: number
  /** MCP HTTP 出口的会话统计，供控制台展示。 */
  exits: () => { sessions: number }
  close: () => Promise<void>
}

function parseAllowList(raw: string | undefined): string[] {
  if (!raw?.trim()) return []
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

export function resolveUiHost(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.MCP_CENTER_UI_HOST?.trim()
  return raw || '127.0.0.1'
}

function extraAllowedHosts(): string[] {
  return parseAllowList(process.env.MCP_CENTER_ALLOWED_HOSTS).map((item) => item.toLowerCase())
}

function extraAllowedOrigins(): string[] {
  return parseAllowList(process.env.MCP_CENTER_ALLOWED_ORIGINS)
}

function isAllowedPort(port: number, boundPort: number): boolean {
  return port === boundPort || VITE_DEV_PORTS.has(port)
}

export function isAllowedHost(host: string | undefined, boundPort: number): boolean {
  if (!host) return false
  const normalized = host.trim().toLowerCase()
  const extras = extraAllowedHosts()
  if (extras.includes('*') || extras.includes(normalized)) return true
  const match = /^(127\.0\.0\.1|localhost):(\d+)$/i.exec(normalized)
  if (!match) return false
  const port = Number(match[2])
  return Number.isInteger(port) && isAllowedPort(port, boundPort)
}

export function isAllowedOrigin(origin: string | undefined, boundPort: number): boolean {
  if (!origin) return true
  const extras = extraAllowedOrigins()
  if (extras.includes('*') || extras.includes(origin)) return true
  const match = /^https?:\/\/(localhost|127\.0\.0\.1):(\d+)$/i.exec(origin)
  if (!match) return false
  const port = Number(match[2])
  return Number.isInteger(port) && isAllowedPort(port, boundPort)
}

export async function startControlServer(
  runtime: CenterRuntime,
  relay: RelayClient,
  deps: ControlDeps,
  sharedOAuth?: McpOAuthServer
): Promise<ControlServer> {
  const router = createApiRouter()
  const oauthServer = sharedOAuth ?? new McpOAuthServer(runtime)
  const httpExits = new HttpExits(runtime, oauthServer)
  let actualPort = runtime.config.uiPort

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin
    const allowOrigin = isAllowedOrigin(origin, actualPort)
    const cors: Record<string, string> = {
      'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
      'access-control-allow-headers': 'content-type,authorization,x-api-key,x-mcp-center',
      'access-control-allow-origin': origin && allowOrigin ? origin : `http://127.0.0.1:${actualPort}`,
      vary: 'origin'
    }

    const send = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...cors })
      res.end(JSON.stringify(data))
    }

    let url: URL
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? `127.0.0.1:${actualPort}`}`)
    } catch {
      send(400, { error: '非法的请求地址' })
      return
    }

    // 签名临时文件下载端点：提前于 Host/Origin 校验，仅依赖 HMAC 签名与过期时间（支持公网直连、Range、download=1、nosniff 与 SVG/HTML 沙箱 CSP）
    const signedFileMatch = /^\/files\/([a-f0-9]{16,32})$/.exec(url.pathname)
    if (signedFileMatch && (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS')) {
      const fileCors: Record<string, string> = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,HEAD,OPTIONS',
        'access-control-allow-headers': 'range'
      }
      const sendFileErr = (status: number, error: string) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...fileCors })
        res.end(JSON.stringify({ error }))
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, fileCors)
        res.end()
        return
      }
      if (!runtime.tempFiles.enabled) {
        sendFileErr(404, '临时文件存储未启用')
        return
      }
      const fileId = signedFileMatch[1]
      const check = runtime.tempFiles.verifyToken(fileId, url.searchParams.get('exp'), url.searchParams.get('sig'))
      if (!check.valid) {
        const status = check.reason === 'expired' ? 410 : 403
        sendFileErr(status, check.reason === 'expired' ? '下载链接已过期' : '下载签名无效')
        return
      }
      const entry = runtime.tempFiles.getEntry(fileId)
      if (!entry) {
        sendFileErr(404, '文件不存在或已过期')
        return
      }
      let totalSize: number
      try {
        const stat = await fs.stat(entry.filePath)
        totalSize = stat.size
      } catch {
        sendFileErr(404, '文件不存在或已清理')
        return
      }
      runtime.tempFiles.touch(fileId)
      const download = url.searchParams.get('download') === '1'
      const safeName = entry.originalName.replace(/[\r\n"\\]/g, '_')
      const asciiName = safeName.replace(/[^\x20-\x7e]/g, '_')
      const baseMime = entry.mimeType.split(';')[0].trim().toLowerCase()
      const needsSandbox = baseMime === 'image/svg+xml' || baseMime === 'text/html'
      const baseHeaders: Record<string, string | number> = {
        ...fileCors,
        'content-type': entry.mimeType,
        'x-content-type-options': 'nosniff',
        'accept-ranges': 'bytes',
        'cache-control': 'private, max-age=300',
        ...(needsSandbox ? { 'content-security-policy': "default-src 'none'; sandbox" } : {}),
        ...(download
          ? {
              'content-disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
            }
          : {})
      }

      if (req.method === 'HEAD') {
        res.writeHead(200, { ...baseHeaders, 'content-length': totalSize })
        res.end()
        return
      }

      const streamFile = (opts?: { start?: number; end?: number }) => {
        const stream = createReadStream(entry.filePath, opts)
        stream.on('error', () => {
          if (!res.headersSent) res.writeHead(500)
          res.end()
        })
        res.on('close', () => stream.destroy())
        stream.pipe(res)
      }

      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : ''
      const rangeMatch = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
      if (rangeMatch && (rangeMatch[1] || rangeMatch[2]) && totalSize > 0) {
        const isSuffix = !rangeMatch[1] && Boolean(rangeMatch[2])
        const start = isSuffix ? Math.max(0, totalSize - Number(rangeMatch[2])) : Number(rangeMatch[1])
        const end = isSuffix
          ? totalSize - 1
          : rangeMatch[2]
            ? Math.min(totalSize - 1, Number(rangeMatch[2]))
            : totalSize - 1
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
          res.writeHead(416, { ...fileCors, 'content-range': `bytes */${totalSize}` })
          res.end()
          return
        }
        res.writeHead(206, {
          ...baseHeaders,
          'content-range': `bytes ${start}-${end}/${totalSize}`,
          'content-length': end - start + 1
        })
        streamFile({ start, end })
        return
      }

      res.writeHead(200, { ...baseHeaders, 'content-length': totalSize })
      streamFile()
      return
    }

    if (!isAllowedHost(req.headers.host, actualPort)) {
      send(403, { error: '非法的主机头（Host），仅允许本机访问控制服务' })
      return
    }

    if (!allowOrigin) {
      send(403, { error: '仅允许本机来源访问控制服务' })
      return
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      res.end()
      return
    }

    const proto =
      typeof req.headers['x-forwarded-proto'] === 'string'
        ? req.headers['x-forwarded-proto'].split(',')[0].trim()
        : 'http'
    const baseOrigin = `${proto}://${req.headers.host ?? `127.0.0.1:${actualPort}`}`

    // OAuth 2.1 发现、动态注册、授权、令牌与上游回调端点
    if (url.pathname.startsWith('/.well-known/oauth-') || url.pathname.startsWith('/oauth/')) {
      const handled = await oauthServer.handlePublicRequest(req, res, url, baseOrigin)
      if (handled) return
    }

    // MCP 出口走独立分支：外部客户端不会带 x-mcp-center 头，也不该被 CSRF 检查拦住。
    const exit = /^\/mcp\/([a-z][a-z0-9-]{1,31})\/?$/.exec(url.pathname)
    if (exit) {
      try {
        await httpExits.handle(req, res, exit[1], baseOrigin)
      } catch (error) {
        if (!res.writableEnded) {
          if (!res.headersSent) {
            res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          }
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
        }
      }
      return
    }

    if (url.pathname === '/api/v1' || url.pathname.startsWith('/api/v1/')) {
      await dispatchApiV1({ req, res, url, runtime, oauth: oauthServer, cors, send })
      return
    }

    if (!url.pathname.startsWith('/api/')) {
      await serveStatic(url.pathname, res)
      return
    }

    const mutating = req.method !== 'GET' && req.method !== 'HEAD'
    if (mutating && req.headers['x-mcp-center'] !== '1') {
      send(400, { error: '缺少本地请求标识 x-mcp-center' })
      return
    }

    try {
      const handled = await router.dispatch({ req, res, url, runtime, relay, deps, oauth: oauthServer, send })
      if (!handled) send(404, { error: '接口不存在' })
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      send(status, { error: error instanceof Error ? error.message : String(error) })
    }
  })

  const wss = new WebSocketServer({ noServer: true })
  const alive = new WeakMap<WebSocket, boolean>()

  server.on('upgrade', (req, socket, head) => {
    if (!isAllowedHost(req.headers.host, actualPort)) {
      socket.destroy()
      return
    }
    let url: URL
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? `127.0.0.1:${actualPort}`}`)
    } catch {
      socket.destroy()
      return
    }
    if (url.pathname !== '/ws' || !isAllowedOrigin(req.headers.origin, actualPort)) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req)
    })
  })

  const broadcast = (event: RuntimeEvent) => {
    const data = JSON.stringify(event)
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN) continue
      if (client.bufferedAmount > MAX_WS_BUFFERED_BYTES) continue
      client.send(data)
    }
  }

  const unsubscribe = runtime.onEvent(broadcast)

  wss.on('connection', (ws) => {
    alive.set(ws, true)
    ws.on('pong', () => {
      alive.set(ws, true)
    })
    ws.send(JSON.stringify({ type: 'snapshot', data: runtime.snapshot() }))
    ws.on('error', () => undefined)
  })

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (alive.get(client) === false) {
        client.terminate()
        continue
      }
      alive.set(client, false)
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.ping()
        } catch {
          client.terminate()
        }
      }
    }
  }, 30_000)
  heartbeat.unref?.()

  const listenHost = resolveUiHost()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(runtime.config.uiPort, listenHost, () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address() as AddressInfo | null
  actualPort = address ? address.port : runtime.config.uiPort
  const displayHost = listenHost === '0.0.0.0' || listenHost === '::' ? '127.0.0.1' : listenHost
  const url = `http://${displayHost}:${actualPort}`

  return {
    url,
    port: actualPort,
    exits: () => httpExits.stats(),
    close: async () => {
      unsubscribe()
      httpExits.dispose()
      clearInterval(heartbeat)
      for (const client of wss.clients) client.terminate()
      wss.close()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    }
  }
}
