import crypto from 'node:crypto'
import type { WebSocket } from 'ws'

const DEFAULT_CALL_TIMEOUT_MS = 150_000
const MIN_CALL_TIMEOUT_MS = 5_000
const MAX_CALL_TIMEOUT_MS = 10 * 60_000
const MAX_PENDING_CALLS = 200
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024
const WS_OPEN = 1

export interface RelayAuthHeaders {
  authorization?: string
  'x-api-key'?: string
}

export interface RelayHttpRequest {
  method: string
  path: string
  headers?: Record<string, string>
  body?: string
  /** True when `body` is base64-encoded binary content (e.g. file uploads). */
  isBase64?: boolean
  publicOrigin: string
  /** Optional channel path prefix (e.g. `/c/<channel>` or `''`). */
  pathPrefix?: string
}

export interface RelayHttpResponse {
  status: number
  headers?: Record<string, string>
  body?: string
  /** True when `body` is base64-encoded binary content (e.g. file downloads). */
  isBase64?: boolean
}

type PendingOutcome =
  | { kind: 'ok'; payload: unknown; httpStatus?: number; httpHeaders?: Record<string, string> }
  | { kind: 'http'; response: RelayHttpResponse }
  | { kind: 'timeout' }
  | { kind: 'disconnected' }
  | { kind: 'send_failed' }

interface PendingCall {
  resolve: (outcome: PendingOutcome) => void
  timer: ReturnType<typeof setTimeout>
}

interface RelayEnvelope {
  type: 'request' | 'response' | 'http' | 'http-response' | 'notification' | 'welcome' | 'ping' | 'pong' | 'error'
  rid?: string
  /** 请求要落到的出口 id；缺省是以 `/mcp?channel=` 连的那个默认出口。 */
  endpoint?: string
  /** 透传给本地中心鉴权的请求头（Authorization / X-API-Key）。 */
  headers?: RelayAuthHeaders
  /** 外部访问中继的公网 origin，用于拼装 RFC 9728 metadata URL。 */
  publicOrigin?: string
  /** 本地中心返回的显式 HTTP 状态码（如 401 / 403）。 */
  httpStatus?: number
  /** 本地中心返回的附加 HTTP 响应头（如 WWW-Authenticate）。 */
  httpHeaders?: Record<string, string>
  /** 中继透传的 OAuth / Well-Known HTTP 请求。 */
  http?: RelayHttpRequest
  /** 本地中心返回的 OAuth / Well-Known HTTP 响应。 */
  httpResponse?: RelayHttpResponse
  payload?: unknown
  message?: string
  workspace?: string
  /** How long the daemon is willing to wait for one call (approval + shell timeouts). */
  callTimeoutMs?: number
}

export interface RoomStatus {
  channel: string
  connected: boolean
  workspace: string
  pending: number
  connectedAt?: string
  lastSeenAt?: string
}

export interface ForwardResult {
  status: number
  headers?: Record<string, string>
  body?: unknown
}

/**
 * One room per channel. It holds the single outbound WebSocket from the local
 * daemon and correlates HTTP JSON-RPC requests with its responses.
 *
 * The relay runs on the user's machine, so rooms live in plain memory; there is
 * no Durable Object or other durable storage involved.
 */
export class RelayRoom {
  private socket: WebSocket | null = null
  private pending = new Map<string, PendingCall>()
  private workspace = ''
  private connectedAt?: string
  private lastSeenAt?: string
  private lastSeenMs?: number
  private lastActivityAt = Date.now()
  private callTimeoutMs = DEFAULT_CALL_TIMEOUT_MS

  constructor(readonly channel: string) {}

  /** True once a daemon has ever attached; used to drop rooms created by a stray request. */
  get everConnected(): boolean {
    return Boolean(this.connectedAt)
  }

  get pendingCount(): number {
    return this.pending.size
  }

  /** Milliseconds since the last attach/forward/message, used by the room reaper. */
  get idleMs(): number {
    return Date.now() - this.lastActivityAt
  }

  get connected(): boolean {
    if (this.socket === null || this.socket.readyState !== WS_OPEN) return false
    // The daemon pings every 20s; treat a long silence as a dead tunnel socket
    // so requests fail fast instead of waiting for the full call timeout.
    if (this.lastSeenMs === undefined) return true
    return Date.now() - this.lastSeenMs < 60_000
  }

  attach(socket: WebSocket, workspace = ''): void {
    // Replace any stale connection from the same channel.
    if (this.socket && this.socket.readyState === WS_OPEN) {
      try {
        this.socket.close(4000, 'replaced by a new connection')
      } catch {
        // ignore
      }
    }
    this.failPending('disconnected')

    const now = Date.now()
    this.socket = socket
    if (workspace) this.workspace = workspace
    this.connectedAt = new Date(now).toISOString()
    this.lastSeenAt = this.connectedAt
    this.lastSeenMs = now
    this.lastActivityAt = now

    socket.on('message', (data) => {
      if (this.socket !== socket) return
      const ts = Date.now()
      this.lastSeenMs = ts
      this.lastSeenAt = new Date(ts).toISOString()
      this.lastActivityAt = ts
      try {
        this.onMessage(JSON.parse(String(data)) as RelayEnvelope)
      } catch {
        // Ignore malformed frames; the daemon validates its own input.
      }
    })

    socket.on('close', () => {
      this.detachSocket(socket)
    })

    socket.on('error', () => {
      this.detachSocket(socket)
      try {
        socket.terminate()
      } catch {
        // ignore
      }
    })

    try {
      socket.send(
        JSON.stringify({
          type: 'welcome',
          message: 'connected to mcp-center relay',
          workspace: this.workspace
        })
      )
    } catch {
      // The socket may have closed between accept and welcome.
    }
  }

  status(): RoomStatus {
    return {
      channel: this.channel,
      connected: this.connected,
      workspace: this.workspace,
      pending: this.pending.size,
      connectedAt: this.connectedAt,
      lastSeenAt: this.lastSeenAt
    }
  }

  /**
   * 转发一条 JSON-RPC 消息。
   *
   * `endpoint` 让一个频道承载多个出口：中继不理解出口，只把它原样放进信封，
   * 由中心自己挑会话。这样公网地址就能写成 `&endpoint=coding` 而不用为每个
   * 出口开一条隧道。
   */
  async forward(
    payload: unknown,
    endpoint = '',
    headers?: RelayAuthHeaders,
    publicOrigin?: string
  ): Promise<ForwardResult> {
    if (!this.connected) {
      return {
        status: 503,
        body: {
          error:
            `mcp-center 未连接：频道 ${this.channel.slice(0, 6)}… 上没有在线中心。` +
            '请在控制台 http://127.0.0.1:8899 点「连接」，或确认中心已启动且中继地址、频道与这条 URL 一致。',
          channel: `${this.channel.slice(0, 6)}…`
        }
      }
    }
    this.lastActivityAt = Date.now()

    if ((this.socket?.bufferedAmount ?? 0) > MAX_BUFFERED_BYTES) {
      return {
        status: 503,
        body: { error: '本地中心连接发送队列积压过多，请稍后重试' }
      }
    }

    const rid = crypto.randomUUID()
    const hasId =
      typeof payload === 'object' &&
      payload !== null &&
      'id' in payload &&
      (payload as { id?: unknown }).id !== undefined

    const authHeaders = headers && (headers.authorization || headers['x-api-key']) ? headers : undefined

    if (!hasId) {
      // JSON-RPC notification: deliver without waiting for a response.
      try {
        this.socket?.send(
          JSON.stringify({
            type: 'request',
            rid,
            payload,
            endpoint: endpoint || undefined,
            headers: authHeaders,
            publicOrigin
          })
        )
      } catch {
        return { status: 502, body: { error: '发送通知失败' } }
      }
      return { status: 202 }
    }

    if (this.pending.size >= MAX_PENDING_CALLS) {
      return { status: 429, body: { error: `本机中继并发请求已达上限（${MAX_PENDING_CALLS}），请稍后重试` } }
    }

    const outcome = await new Promise<PendingOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid)
        resolve({ kind: 'timeout' })
      }, this.callTimeoutMs)

      this.pending.set(rid, { resolve, timer })
      try {
        this.socket?.send(
          JSON.stringify({
            type: 'request',
            rid,
            payload,
            endpoint: endpoint || undefined,
            headers: authHeaders,
            publicOrigin
          })
        )
      } catch {
        clearTimeout(timer)
        this.pending.delete(rid)
        resolve({ kind: 'send_failed' })
      }
    })

    if (outcome.kind === 'disconnected') {
      return {
        status: 503,
        body: {
          error: '本地中心连接已断开，请求未能完成；请确认 mcp-center 在线后重试。'
        }
      }
    }

    if (outcome.kind === 'send_failed') {
      return {
        status: 502,
        body: { error: '向本地中心发送请求失败' }
      }
    }

    if (outcome.kind === 'timeout') {
      return {
        status: 504,
        body: {
          error:
            '等待本地中心响应超时：它可能卡在人工审批（见控制台审批卡）或长命令上；长任务请改用 sh_run 的后台模式。'
        }
      }
    }

    if (outcome.kind === 'http') {
      return { status: outcome.response.status, headers: outcome.response.headers, body: outcome.response.body }
    }

    return {
      status: outcome.httpStatus ?? 200,
      ...(outcome.httpHeaders ? { headers: outcome.httpHeaders } : {}),
      body: outcome.payload
    }
  }

  /** 透传 OAuth 2.1 / Well-Known HTTP 请求到本地中心。 */
  async forwardHttp(request: RelayHttpRequest): Promise<RelayHttpResponse> {
    if (!this.connected) {
      return {
        status: 503,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          error: `mcp-center 未连接：频道 ${this.channel.slice(0, 6)}… 上没有在线中心。`
        })
      }
    }
    this.lastActivityAt = Date.now()

    if ((this.socket?.bufferedAmount ?? 0) > MAX_BUFFERED_BYTES) {
      return {
        status: 503,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ error: '本地中心连接发送队列积压过多，请稍后重试' })
      }
    }

    if (this.pending.size >= MAX_PENDING_CALLS) {
      return {
        status: 429,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ error: `本机中继并发请求已达上限（${MAX_PENDING_CALLS}），请稍后重试` })
      }
    }

    const rid = crypto.randomUUID()
    const timeoutMs = Math.min(this.callTimeoutMs, 30_000)
    const outcome = await new Promise<PendingOutcome>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid)
        resolve({ kind: 'timeout' })
      }, timeoutMs)

      this.pending.set(rid, { resolve, timer })
      try {
        this.socket?.send(JSON.stringify({ type: 'http', rid, http: request }))
      } catch {
        clearTimeout(timer)
        this.pending.delete(rid)
        resolve({ kind: 'send_failed' })
      }
    })

    if (outcome.kind === 'http') return outcome.response
    if (outcome.kind === 'timeout') {
      return {
        status: 504,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ error: '等待本地中心 OAuth 响应超时' })
      }
    }
    return {
      status: 503,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error: '本地中心连接中断，OAuth 请求未能完成' })
    }
  }

  close(): void {
    this.failPending('disconnected')
    const socket = this.socket
    this.socket = null
    if (socket) {
      try {
        socket.terminate()
      } catch {
        // ignore
      }
    }
  }

  private detachSocket(socket: WebSocket): void {
    if (this.socket !== socket) return
    this.socket = null
    this.failPending('disconnected')
  }

  private onMessage(message: RelayEnvelope): void {
    if (message.type === 'welcome') {
      this.workspace = message.workspace ?? ''
      if (typeof message.callTimeoutMs === 'number' && Number.isFinite(message.callTimeoutMs)) {
        this.callTimeoutMs = Math.min(
          MAX_CALL_TIMEOUT_MS,
          Math.max(MIN_CALL_TIMEOUT_MS, Math.round(message.callTimeoutMs))
        )
      }
      return
    }

    if (message.type === 'ping') {
      this.send({ type: 'pong' })
      return
    }

    if (message.type === 'pong') return

    if (message.type === 'error') {
      this.failPending('disconnected')
      return
    }

    if (message.type === 'response' && message.rid) {
      const call = this.pending.get(message.rid)
      if (!call) return
      clearTimeout(call.timer)
      this.pending.delete(message.rid)
      call.resolve({
        kind: 'ok',
        payload: message.payload,
        httpStatus: message.httpStatus,
        httpHeaders: message.httpHeaders
      })
      return
    }

    if (message.type === 'http-response' && message.rid && message.httpResponse) {
      const call = this.pending.get(message.rid)
      if (!call) return
      clearTimeout(call.timer)
      this.pending.delete(message.rid)
      call.resolve({
        kind: 'http',
        response: message.httpResponse
      })
    }
  }

  private send(message: RelayEnvelope): void {
    if (this.socket?.readyState !== WS_OPEN) return
    if ((this.socket.bufferedAmount ?? 0) > MAX_BUFFERED_BYTES) return
    try {
      this.socket.send(JSON.stringify(message))
    } catch {
      // ignore
    }
  }

  private failPending(reason: 'disconnected' | 'timeout' = 'disconnected'): void {
    for (const call of this.pending.values()) {
      clearTimeout(call.timer)
      call.resolve({ kind: reason })
    }
    this.pending.clear()
  }
}
