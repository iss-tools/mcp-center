import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { parseRelayEndpoint } from '@iss-ai/mcp-center-shared'
import { VERSION } from '@iss-ai/mcp-center-shared/node'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import { WebSocket } from 'ws'
import { createGatewayServer, notifyToolListChanged } from '../mcp/gateway-server.js'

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

interface RelayMessage {
  type: 'request' | 'response' | 'notification' | 'ping' | 'pong' | 'welcome' | 'aliases' | 'error'
  rid?: string
  /** 目标出口 id；缺省是默认出口。 */
  endpoint?: string
  payload?: JSONRPCMessage
  message?: string
  workspace?: string
  callTimeoutMs?: number
  aliases?: Record<string, string>
}

/**
 * 中继客户端：中心主动外拨 WebSocket 到 relay，把网关挂到自己的房间里。
 *
 * 这样内网机器不需要公网 IP，外部客户端只要访问 relay 的 `/mcp?channel=…`。
 * 连接断了按指数退避重连；每次重连都新建一个网关 Server 会话，避免复用
 * 已关闭的 session。
 */
/** 一个出口在中继上的会话；`ids` 映射 `rid -> originalId`，避免并发同 id 请求互相覆盖。 */
interface RelaySession {
  server: Server
  transport: RelayTransport
  ids: Map<string, string | number>
}

export interface RelayClientOptions {
  /** 提供本机中继守护密钥（连接本地中继时附带 x-center-daemon-secret）。 */
  getDaemonSecret?: () => string | undefined
}

export class RelayClient {
  private socket?: WebSocket
  /** key 是出口 id，`''` 表示默认出口。 */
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
      if (event.type === 'catalog') {
        for (const session of this.sessions.values()) void notifyToolListChanged(session.server)
        return
      }
      if (event.type === 'config') {
        this.syncAliases()
      }
    })
  }

  /** 把最新的分组独立凭证映射实时同步给中继，无需断线重连。 */
  syncAliases(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return
    this.send({ type: 'aliases', aliases: this.runtime.endpointAliases() })
  }

  get connected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN && this.sessions.size > 0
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

    // Drop the socket reference right away: leaving a CLOSING socket behind
    // made an immediate reconnect a no-op.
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

    // Ignore sockets that are still alive, but clean up stale ones so a manual
    // connect always gets a fresh attempt.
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

      // 默认出口随连接建立：没有它，客户端连上后第一句 listTools 就要多等一次握手。
      void this.sessionFor('').catch((error: unknown) => {
        this.failAndRetry(error instanceof Error ? error.message : String(error))
      })

      this.send({
        type: 'welcome',
        workspace: this.runtime.config.workspace,
        callTimeoutMs: this.runtime.config.relayTimeoutMs,
        aliases: this.runtime.endpointAliases()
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
   * 取（或建立）某个出口的会话。
   *
   * 会话按出口分开而不是共用一个：`Server` 实例持有自己的工具视图与协议状态，
   * 混用一个会让 A 出口的 listTools 结果出现在 B 出口上。出口不存在时返回
   * undefined，调用方负责回一条 JSON-RPC 错误，而不是静默超时。
   */
  private sessionFor(endpointId: string): Promise<RelaySession | undefined> {
    const ready = this.sessions.get(endpointId)
    if (ready) return Promise.resolve(ready)
    const inflight = this.opening.get(endpointId)
    if (inflight) return inflight

    // 不传 endpoint 的地址是「全量」，显式指定时按那个出口投影。
    if (endpointId && !this.runtime.viewOf(endpointId)) return Promise.resolve(undefined)

    const task = (async () => {
      const transport = new RelayTransport((message) => this.writeMessage(endpointId, message))
      const sessionId = `relay:${endpointId || 'default'}`
      const server = createGatewayServer(this.runtime, endpointId ? () => this.runtime.viewOf(endpointId) : undefined, {
        clientSource: 'remote',
        sessionId
      })
      await server.connect(transport)
      const session: RelaySession = { server, transport, ids: new Map() }
      this.sessions.set(endpointId, session)
      return session
    })().finally(() => this.opening.delete(endpointId))

    this.opening.set(endpointId, task)
    return task
  }

  private dropSession(endpointId: string): void {
    const session = this.sessions.get(endpointId)
    if (!session) return
    this.sessions.delete(endpointId)
    this.runtime.clearSessionTrustedRoots(`relay:${endpointId || 'default'}`)
    session.ids.clear()
    void session.server.close().catch(() => undefined)
  }

  private closeSession(): void {
    for (const endpointId of [...this.sessions.keys()]) this.dropSession(endpointId)
  }

  /**
   * Detach handlers and close a socket we no longer track. A late 'error' from
   * the abandoned socket must not surface as an unhandled event.
   */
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

    if (!message.payload) return

    const endpointId = message.endpoint ?? ''
    // 出口被删 / 停用后，旧地址上的会话要立刻失效：否则它还会用旧视图回答。
    if (endpointId && !this.runtime.viewOf(endpointId)) {
      this.dropSession(endpointId)
      this.replyMissingEndpoint(message, endpointId)
      return
    }

    const session = await this.sessionFor(endpointId)
    if (!session) {
      this.replyMissingEndpoint(message, endpointId)
      return
    }

    let inbound: JSONRPCMessage = message.payload
    if (message.type === 'request' && message.rid && 'id' in message.payload) {
      const originalId = message.payload.id
      if (originalId !== undefined) {
        session.ids.set(message.rid, originalId)
        inbound = { ...message.payload, id: message.rid } as JSONRPCMessage
      }
    }

    session.transport.receive(inbound)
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

  private writeMessage(endpointId: string, message: JSONRPCMessage): void {
    if ('id' in message && message.id !== undefined && ('result' in message || 'error' in message)) {
      const session = this.sessions.get(endpointId)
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
