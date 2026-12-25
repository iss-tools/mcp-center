import fs from 'node:fs/promises'
import type http from 'node:http'
import { Readable } from 'node:stream'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  effectiveEndpointAuth,
  parseRelayEndpoint,
  principalAllowsEndpoint,
  type AuthPrincipal
} from '@iss-ai/mcp-center-shared'
import { VERSION } from '@iss-ai/mcp-center-shared/node'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import { WebSocket } from 'ws'
import { dispatchApiV1 } from '../api-v1/index.js'
import { extractTokenFromHeaders, resolveRequestPrincipal } from '../auth.js'
import { createGatewayServer, notifyToolListChanged } from '../mcp/gateway-server.js'
import type { McpOAuthServer } from '../oauth/server.js'

const HEARTBEAT_INTERVAL_MS = 20_000
const HEARTBEAT_TIMEOUT_MS = 55_000
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024

class RelayTransport implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void

  constructor(private readonly write: (message: JSONRPCMessage) => void) {}

  async start(): Promise<void> {
    // The outbound WebSocket is already open when this transport is attached.
  }

  async send(message: JSONRPCMessage): Promise<void> {
    this.write(message)
  }

  async close(): Promise<void> {
    this.onclose?.()
  }

  receive(message: JSONRPCMessage): void {
    this.onmessage?.(message)
  }
}

export interface RelayAuthHeaders {
  authorization?: string
  'x-api-key'?: string
}

export interface RelayHttpRequest {
  method: string
  path: string
  headers?: Record<string, string>
  body?: string
  isBase64?: boolean
  publicOrigin: string
  pathPrefix?: string
}

export interface RelayHttpResponse {
  status: number
  headers?: Record<string, string>
  body?: string
  isBase64?: boolean
}

interface RelayMessage {
  type: 'request' | 'response' | 'http' | 'http-response' | 'notification' | 'ping' | 'pong' | 'welcome' | 'error'
  rid?: string
  /** 目标出口 id；缺省是默认出口。 */
  endpoint?: string
  /** 中继透传的鉴权请求头（Authorization / X-API-Key）。 */
  headers?: RelayAuthHeaders
  /** 外部访问中继的公网 origin，用于拼装 RFC 9728 resource_metadata URL。 */
  publicOrigin?: string
  /** 显式返回给中继 HTTP 层的状态码（如 401 / 403）。 */
  httpStatus?: number
  /** 显式返回给中继 HTTP 层的响应头（如 WWW-Authenticate）。 */
  httpHeaders?: Record<string, string>
  /** 中继透传的 OAuth / Well-Known HTTP 请求。 */
  http?: RelayHttpRequest
  /** 返回给中继的 OAuth / Well-Known HTTP 响应。 */
  httpResponse?: RelayHttpResponse
  payload?: JSONRPCMessage | Record<string, unknown>
  message?: string
  workspace?: string
  callTimeoutMs?: number
}

/**
 * 中继客户端：中心主动外拨 WebSocket 到 relay，把网关挂到自己的房间里。
 *
 * `channel` 仅作为隧道房间路由键；外部请求统一复用全局 `defaultExitAuth`
 * 与 API Key / OAuth 2.1 主体凭证鉴权（中继流量视为远端请求），并按
 * `(endpoint, principal)` 隔离会话。
 */
interface RelaySession {
  endpointId: string
  server: Server
  transport: RelayTransport
  principal?: AuthPrincipal
  setPrincipal: (next: AuthPrincipal | undefined) => void
  ids: Map<string, string | number>
}

export interface RelayClientOptions {
  /** 提供本机中继守护密钥（连接本地中继时附带 x-center-daemon-secret）。 */
  getDaemonSecret?: () => string | undefined
  /** 共享 OAuth 2.1 服务实例，用于校验中继转发的 `mco_...` 访问令牌。 */
  oauth?: McpOAuthServer
}

export class RelayClient {
  private socket?: WebSocket
  /** key 是 `${endpointId}::${principalKey}`，确保不同凭证的会话互相隔离。 */
  private readonly sessions = new Map<string, RelaySession>()
  /** 正在建立中的会话：首条请求必须等 `connect()` 完成，否则消息会在 handler 挂上之前丢掉。 */
  private readonly opening = new Map<string, Promise<RelaySession | undefined>>()
  private retryTimer?: NodeJS.Timeout
  private pingTimer?: NodeJS.Timeout
  private shouldRun = false
  private attempt = 0
  private hasConnectedOnce = false
  private lastPongAt = 0

  constructor(
    private readonly runtime: CenterRuntime,
    private readonly options: RelayClientOptions = {}
  ) {
    this.runtime.onEvent((event) => {
      if (event.type !== 'catalog') return
      for (const session of this.sessions.values()) void notifyToolListChanged(session.server)
    })
  }

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN
  }

  /** Whether the client is supposed to stay connected (connecting, connected or retrying). */
  get active(): boolean {
    return this.shouldRun
  }

  connect(): void {
    this.shouldRun = true
    this.attempt = 0
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = undefined
    }
    this.open()
  }

  disconnect(): void {
    this.shouldRun = false
    if (this.retryTimer) clearTimeout(this.retryTimer)
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.retryTimer = undefined
    this.pingTimer = undefined

    const socket = this.socket
    this.socket = undefined
    if (socket) this.abandon(socket)

    this.closeSession()
    this.runtime.setRelayStatus({
      state: 'disconnected',
      relayUrl: this.runtime.config.relayUrl,
      channel: this.runtime.config.channel,
      mcpUrl: this.runtime.mcpUrl,
      connectedAt: undefined,
      lastError: undefined
    })
  }

  reconnect(): void {
    this.disconnect()
    this.connect()
  }

  private open(): void {
    if (!this.shouldRun) return

    if (this.socket) {
      const state = this.socket.readyState
      if (state === WebSocket.OPEN || state === WebSocket.CONNECTING) return
      const stale = this.socket
      this.socket = undefined
      this.abandon(stale)
      this.closeSession()
    }

    const url = this.runtime.relayWsUrl
    this.runtime.setRelayStatus({
      state: 'connecting',
      relayUrl: this.runtime.config.relayUrl,
      channel: this.runtime.config.channel,
      mcpUrl: this.runtime.mcpUrl
    })

    const headers: Record<string, string> = {
      'x-center-client': `mcp-center/${VERSION}`,
      'x-center-workspace': encodeURIComponent(this.runtime.config.workspace),
      'x-center-channel': this.runtime.config.channel
    }
    const isLocal = parseRelayEndpoint(this.runtime.config.relayUrl).local
    const daemonSecret = isLocal
      ? (this.options.getDaemonSecret?.() ?? process.env.RELAY_DAEMON_SECRET?.trim())
      : process.env.RELAY_DAEMON_SECRET?.trim()
    if (daemonSecret) {
      headers['x-center-daemon-secret'] = daemonSecret
    }

    let socket: WebSocket
    try {
      socket = new WebSocket(url, { headers })
    } catch (error) {
      this.failAndRetry(error instanceof Error ? error.message : String(error))
      return
    }

    this.socket = socket
    let settled = false

    socket.on('open', () => {
      settled = true
      this.attempt = 0
      this.lastPongAt = Date.now()
      const reconnects = this.runtime.relayStatus.reconnects + (this.hasConnectedOnce ? 1 : 0)
      this.hasConnectedOnce = true
      this.runtime.setRelayStatus({
        state: 'connected',
        connectedAt: new Date().toISOString(),
        lastError: undefined,
        reconnects
      })

      this.send({
        type: 'welcome',
        workspace: this.runtime.config.workspace,
        callTimeoutMs: this.runtime.config.relayTimeoutMs
      })

      if (this.pingTimer) clearInterval(this.pingTimer)
      this.pingTimer = setInterval(() => {
        if (this.socket !== socket) return
        if (Date.now() - this.lastPongAt > HEARTBEAT_TIMEOUT_MS) {
          this.runtime.setRelayStatus({ lastError: '与中继的心跳超时，正在重连' })
          try {
            socket.terminate()
          } catch {
            // ignore
          }
          return
        }
        this.send({ type: 'ping' })
      }, HEARTBEAT_INTERVAL_MS)
      this.pingTimer.unref?.()
    })

    socket.on('pong', () => {
      this.lastPongAt = Date.now()
    })

    socket.on('message', (data) => {
      this.lastPongAt = Date.now()
      try {
        void this.handleMessage(JSON.parse(data.toString()) as RelayMessage)
      } catch (error) {
        this.runtime.setRelayStatus({
          lastError: `无法解析中继消息：${error instanceof Error ? error.message : String(error)}`
        })
      }
    })

    socket.on('error', (error) => {
      if (!settled) {
        if (this.socket === socket) this.socket = undefined
        this.failAndRetry(error.message)
      } else {
        this.runtime.setRelayStatus({ lastError: error.message })
      }
    })

    socket.on('close', () => {
      if (this.socket === socket) this.socket = undefined
      if (this.pingTimer) clearInterval(this.pingTimer)
      this.pingTimer = undefined
      this.closeSession()
      if (!this.shouldRun) {
        this.runtime.setRelayStatus({ state: 'disconnected', connectedAt: undefined })
        return
      }
      this.runtime.setRelayStatus({
        state: 'error',
        connectedAt: undefined,
        lastError: '与中继的连接已断开，正在重连'
      })
      this.scheduleRetry()
    })
  }

  /**
   * 复用全局 `defaultExitAuth` + API Key / OAuth 2.1 鉴权。
   * 中继请求恒视作远端流量，因此在 `local-open` 与 `required` 模式下均要求携带有效凭证。
   */
  private buildWwwAuthenticate(endpointId: string, allowOAuth: boolean, publicOrigin?: string): string {
    const origin = publicOrigin?.replace(/\/$/, '')
    const channel = this.runtime.config?.channel
    if (allowOAuth && this.options.oauth && origin && channel) {
      const epQuery = endpointId ? `?endpoint=${encodeURIComponent(endpointId)}` : ''
      const metaUrl = `${origin}/.well-known/oauth-protected-resource/c/${encodeURIComponent(channel)}/mcp${epQuery}`
      return `Bearer realm="mcp-center", resource_metadata="${metaUrl}"`
    }
    return 'Bearer realm="mcp-center"'
  }

  private authenticate(
    headers: RelayAuthHeaders | undefined,
    endpointId: string,
    publicOrigin?: string
  ):
    { ok: true; principal?: AuthPrincipal } | { ok: false; status: 401 | 403; error: string; wwwAuthenticate: string } {
    const authCfg = effectiveEndpointAuth(this.runtime.config?.defaultExitAuth)
    const allowOAuth = authCfg.allowOAuth !== false
    const requireAuth = authCfg.mode !== 'none'
    const token = extractTokenFromHeaders(headers)
    const wwwAuth = this.buildWwwAuthenticate(endpointId, allowOAuth, publicOrigin)

    let principal: AuthPrincipal | undefined
    if (token) {
      const resolved = resolveRequestPrincipal(this.runtime, this.options.oauth, token, allowOAuth)
      if (!resolved) {
        if (requireAuth) {
          return {
            ok: false,
            status: 401,
            error: '无效、已过期或已吊销的访问凭证',
            wwwAuthenticate: wwwAuth
          }
        }
      } else {
        principal = resolved
      }
    } else if (requireAuth) {
      return {
        ok: false,
        status: 401,
        error: '通过中继访问 MCP 出口需要携带有效凭证（Authorization: Bearer <token> 或 X-API-Key）',
        wwwAuthenticate: wwwAuth
      }
    }

    const targetEndpoint = endpointId || 'all'
    if (principal && !principalAllowsEndpoint(principal, targetEndpoint)) {
      return {
        ok: false,
        status: 403,
        error: `当前凭证无权访问出口 ${targetEndpoint}`,
        wwwAuthenticate: 'Bearer error="insufficient_scope", error_description="Endpoint not allowed"'
      }
    }

    return { ok: true, principal }
  }

  private sessionKey(endpointId: string, principal?: AuthPrincipal): string {
    const principalKey = principal ? `${principal.kind}:${principal.id}` : 'anon'
    return `${endpointId}::${principalKey}`
  }

  /**
   * 取（或建立）某个 `(endpoint, principal)` 组合对应的会话。
   */
  private sessionFor(endpointId: string, principal?: AuthPrincipal): Promise<RelaySession | undefined> {
    const key = this.sessionKey(endpointId, principal)
    const ready = this.sessions.get(key)
    if (ready) {
      ready.principal = principal
      ready.setPrincipal(principal)
      return Promise.resolve(ready)
    }
    const inflight = this.opening.get(key)
    if (inflight) return inflight

    if (endpointId && !this.runtime.viewOf(endpointId)) return Promise.resolve(undefined)

    const task = (async () => {
      let currentPrincipal = principal
      const transport = new RelayTransport((message) => this.writeMessage(key, endpointId, message))
      const sessionId = `relay:${key}`
      const server = createGatewayServer(this.runtime, endpointId ? () => this.runtime.viewOf(endpointId) : undefined, {
        clientSource: 'remote',
        sessionId,
        principal: () => currentPrincipal
      })
      await server.connect(transport)
      const session: RelaySession = {
        endpointId,
        server,
        transport,
        principal: currentPrincipal,
        setPrincipal: (next) => {
          currentPrincipal = next
        },
        ids: new Map()
      }
      this.sessions.set(key, session)
      return session
    })().finally(() => this.opening.delete(key))

    this.opening.set(key, task)
    return task
  }

  private dropSessionByKey(key: string): void {
    const session = this.sessions.get(key)
    if (!session) return
    this.sessions.delete(key)
    this.runtime.clearSessionTrustedRoots(`relay:${key}`)
    session.ids.clear()
    void session.server.close().catch(() => undefined)
  }

  private dropSessionsForEndpoint(endpointId: string): void {
    for (const [key, session] of [...this.sessions.entries()]) {
      if (session.endpointId === endpointId) this.dropSessionByKey(key)
    }
  }

  private closeSession(): void {
    for (const key of [...this.sessions.keys()]) this.dropSessionByKey(key)
  }

  private abandon(socket: WebSocket): void {
    socket.removeAllListeners('message')
    socket.removeAllListeners('pong')
    socket.removeAllListeners('close')
    socket.removeAllListeners('error')
    socket.on('error', () => undefined)
    try {
      socket.close()
    } catch {
      // ignore
    }
  }

  private scheduleRetry(): void {
    if (!this.shouldRun || this.retryTimer) return
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(this.attempt, 5)) + Math.floor(Math.random() * 400)
    this.attempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      this.open()
    }, delay)
    this.retryTimer.unref?.()
  }

  private failAndRetry(message: string): void {
    this.runtime.setRelayStatus({ state: 'error', lastError: message })
    this.scheduleRetry()
  }

  private async handleMessage(message: RelayMessage): Promise<void> {
    if (message.type === 'welcome' || message.type === 'pong') return
    if (message.type === 'error') {
      this.runtime.setRelayStatus({ lastError: message.message ?? '中继返回错误' })
      return
    }
    if (message.type === 'ping') {
      this.send({ type: 'pong' })
      return
    }

    if (message.type === 'http' && message.rid && message.http) {
      if (message.http.path.startsWith('/files/')) {
        const httpResponse = await this.handleRelayFileRequest(message.http)
        this.send({ type: 'http-response', rid: message.rid, httpResponse })
        return
      }
      if (/^\/api\/v1\/files(?:\/|\?|$)/.test(message.http.path)) {
        const httpResponse = await this.handleRelayApiFilesRequest(message.http)
        this.send({ type: 'http-response', rid: message.rid, httpResponse })
        return
      }
      if (!this.options.oauth) {
        this.send({
          type: 'http-response',
          rid: message.rid,
          httpResponse: {
            status: 404,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ error: 'OAuth 2.1 未启用' })
          }
        })
        return
      }
      try {
        const httpResponse = await this.options.oauth.handleRelayHttpRequest(message.http)
        this.send({ type: 'http-response', rid: message.rid, httpResponse })
      } catch (error) {
        this.send({
          type: 'http-response',
          rid: message.rid,
          httpResponse: {
            status: 500,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ error: error instanceof Error ? error.message : String(error) })
          }
        })
      }
      return
    }

    if (!message.payload) return

    const endpointId = message.endpoint ?? ''
    const auth = this.authenticate(message.headers, endpointId, message.publicOrigin)
    if (!auth.ok) {
      if (message.type === 'request' && message.rid) {
        this.send({
          type: 'response',
          rid: message.rid,
          endpoint: endpointId || undefined,
          httpStatus: auth.status,
          httpHeaders: { 'www-authenticate': auth.wwwAuthenticate },
          payload: { error: auth.error }
        })
      }
      return
    }

    if (endpointId && !this.runtime.viewOf(endpointId)) {
      this.dropSessionsForEndpoint(endpointId)
      this.replyMissingEndpoint(message, endpointId)
      return
    }

    const session = await this.sessionFor(endpointId, auth.principal)
    if (!session) {
      this.replyMissingEndpoint(message, endpointId)
      return
    }

    let inbound = message.payload as JSONRPCMessage
    if (message.type === 'request' && message.rid && 'id' in inbound) {
      const originalId = inbound.id
      if (originalId !== undefined) {
        session.ids.set(message.rid, originalId)
        inbound = { ...inbound, id: message.rid } as JSONRPCMessage
      }
    }

    session.transport.receive(inbound)
  }

  private async handleRelayApiFilesRequest(httpReq: RelayHttpRequest): Promise<RelayHttpResponse> {
    const rawBody = httpReq.body
      ? httpReq.isBase64
        ? Buffer.from(httpReq.body, 'base64')
        : Buffer.from(httpReq.body, 'utf8')
      : Buffer.alloc(0)
    const reqStream = Readable.from(rawBody.byteLength > 0 ? [rawBody] : []) as unknown as http.IncomingMessage
    reqStream.method = httpReq.method
    reqStream.url = httpReq.path
    reqStream.headers = { ...(httpReq.headers ?? {}) }

    let statusCode = 200
    let resHeaders: Record<string, string> = {}
    const chunks: Buffer[] = []
    const resState: {
      writableEnded: boolean
      headersSent: boolean
      writeHead: (code: number, headers?: Record<string, string | number | string[]>) => unknown
      end: (chunk?: unknown) => void
    } = {
      writableEnded: false,
      headersSent: false,
      writeHead(code: number, headers?: Record<string, string | number | string[]>) {
        statusCode = code
        resState.headersSent = true
        if (headers) {
          for (const [k, v] of Object.entries(headers)) {
            resHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v)
          }
        }
        return resState
      },
      end(chunk?: unknown) {
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'))
        }
        resState.writableEnded = true
      }
    }
    const resMock = resState as unknown as http.ServerResponse

    const url = new URL(httpReq.path, httpReq.publicOrigin || 'http://127.0.0.1')
    const cors: Record<string, string> = {}
    const send = (status: number, data: unknown) => {
      statusCode = status
      resHeaders = { 'content-type': 'application/json; charset=utf-8' }
      chunks.length = 0
      chunks.push(Buffer.from(JSON.stringify(data), 'utf8'))
      resState.writableEnded = true
    }

    await dispatchApiV1({
      req: reqStream,
      res: resMock,
      url,
      runtime: this.runtime,
      oauth: this.options.oauth,
      cors,
      send
    })

    return {
      status: statusCode,
      headers: resHeaders,
      body: Buffer.concat(chunks).toString('utf8')
    }
  }

  private async handleRelayFileRequest(httpReq: RelayHttpRequest): Promise<RelayHttpResponse> {
    const jsonRes = (status: number, error: string): RelayHttpResponse => ({
      status,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error })
    })
    if (httpReq.method !== 'GET' && httpReq.method !== 'HEAD') {
      return jsonRes(405, '仅支持 GET 或 HEAD 请求')
    }
    if (!this.runtime.tempFiles.enabled) {
      return jsonRes(404, '临时文件存储未启用')
    }
    let parsed: URL
    try {
      parsed = new URL(httpReq.path, 'http://127.0.0.1')
    } catch {
      return jsonRes(400, '非法的请求地址')
    }
    const match = /^\/files\/([a-f0-9]{16,32})$/.exec(parsed.pathname)
    if (!match) return jsonRes(404, '文件不存在')
    const fileId = match[1]!
    const check = this.runtime.tempFiles.verifyToken(
      fileId,
      parsed.searchParams.get('exp'),
      parsed.searchParams.get('sig')
    )
    if (!check.valid) {
      return jsonRes(
        check.reason === 'expired' ? 410 : 403,
        check.reason === 'expired' ? '下载链接已过期' : '下载签名无效'
      )
    }
    const entry = this.runtime.tempFiles.getEntry(fileId)
    if (!entry) return jsonRes(404, '文件不存在或已过期')
    // Keep base64 payload safely under the relay's 4MB WS frame limit per response chunk.
    const maxRelayChunkBytes = 2_800_000
    let totalSize: number
    try {
      const stat = await fs.stat(entry.filePath)
      totalSize = stat.size
    } catch {
      return jsonRes(404, '文件不存在或已清理')
    }

    const download = parsed.searchParams.get('download') === '1'
    const safeName = entry.originalName.replace(/[\r\n"\\]/g, '_')
    const asciiName = safeName.replace(/[^\x20-\x7e]/g, '_')
    const baseMime = entry.mimeType.split(';')[0].trim().toLowerCase()
    const needsSandbox = baseMime === 'image/svg+xml' || baseMime === 'text/html'
    const headers: Record<string, string> = {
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

    if (httpReq.method === 'HEAD') {
      this.runtime.tempFiles.touch(fileId)
      return { status: 200, headers: { ...headers, 'content-length': String(totalSize) }, body: '' }
    }

    const rangeHeader = typeof httpReq.headers?.range === 'string' ? httpReq.headers.range : ''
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
        return {
          status: 416,
          headers: { 'content-range': `bytes */${totalSize}` },
          body: ''
        }
      }
      const chunkLength = end - start + 1
      if (chunkLength > maxRelayChunkBytes) {
        return jsonRes(413, '分片大小超过中继直传上限（约 2.6 MB），请缩小 Range 请求范围')
      }
      const buf = Buffer.alloc(chunkLength)
      const handle = await fs.open(entry.filePath, 'r')
      let bytesRead: number
      try {
        const result = await handle.read(buf, 0, chunkLength, start)
        bytesRead = result.bytesRead
      } finally {
        await handle.close()
      }
      const slice = bytesRead < chunkLength ? buf.subarray(0, bytesRead) : buf
      const actualEnd = bytesRead > 0 ? start + bytesRead - 1 : start
      this.runtime.tempFiles.touch(fileId)
      return {
        status: 206,
        headers: {
          ...headers,
          'content-range': `bytes ${start}-${actualEnd}/${totalSize}`,
          'content-length': String(bytesRead)
        },
        body: slice.toString('base64'),
        isBase64: true
      }
    }

    if (totalSize > maxRelayChunkBytes) {
      return jsonRes(413, '文件超过中继整包直传上限（约 2.6 MB），请使用 Range 分片下载或直连本机地址')
    }
    let buf: Buffer
    try {
      buf = await fs.readFile(entry.filePath)
    } catch {
      return jsonRes(404, '文件不存在或已清理')
    }
    this.runtime.tempFiles.touch(fileId)
    return {
      status: 200,
      headers: { ...headers, 'content-length': String(totalSize) },
      body: buf.toString('base64'),
      isBase64: true
    }
  }

  /** 出口不存在时明确回一条错误：客户端看到 404 语义，比等到超时好排查。 */
  private replyMissingEndpoint(message: RelayMessage, endpointId: string): void {
    if (message.type !== 'request' || !message.rid) return
    const id = message.payload && 'id' in message.payload ? message.payload.id : null
    const payload = {
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code: -32602, message: `出口不存在或已停用：${endpointId || '默认出口'}` }
    } as unknown as JSONRPCMessage
    this.send({ type: 'response', rid: message.rid, endpoint: endpointId || undefined, payload })
  }

  private writeMessage(sessionKey: string, endpointId: string, message: JSONRPCMessage): void {
    if ('id' in message && message.id !== undefined && ('result' in message || 'error' in message)) {
      const session = this.sessions.get(sessionKey)
      const rid = String(message.id)
      if (session && session.ids.has(rid)) {
        const originalId = session.ids.get(rid)!
        session.ids.delete(rid)
        const restored = { ...message, id: originalId } as JSONRPCMessage
        this.send({ type: 'response', rid, endpoint: endpointId || undefined, payload: restored })
        return
      }
    }
    this.send({ type: 'notification', endpoint: endpointId || undefined, payload: message })
  }

  private send(message: RelayMessage): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return
    if (this.socket.bufferedAmount > MAX_BUFFERED_BYTES) {
      this.runtime.setRelayStatus({ lastError: '中继发送队列积压过多，暂缓发送' })
      return
    }
    try {
      this.socket.send(JSON.stringify(message))
    } catch {
      // ignore
    }
  }
}
