import crypto from 'node:crypto'
import type http from 'node:http'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import { createGatewayServer, notifyToolListChanged } from '../mcp/gateway-server.js'

const MAX_SESSIONS = 200
const SESSION_IDLE_MS = 30 * 60_000
const REAP_INTERVAL_MS = 60_000

interface ExitSession {
  endpointId: string
  transport: StreamableHTTPServerTransport
  server: Server
  lastActiveAt: number
}

/**
 * HTTP 出口：每个出口一个 MCP 端点（`/mcp/<endpointId>`）。
 *
 * 这是「多个出口」最自然的形态——客户端填不同的 URL 就拿到不同的工具视图。
 * 每个会话一套 transport + Server，因为 Streamable HTTP 的会话是独立的：
 * 一个客户端断开不该影响另一个的工具清单与请求顺序。
 *
 * 绑定在控制台同一个 HTTP server 上（127.0.0.1），所以默认只本机可达；
 * 要对外暴露由隧道或反向代理负责，鉴权也在那一层——和 channel 的取舍一致。
 */
export class HttpExits {
  private readonly sessions = new Map<string, ExitSession>()
  private readonly unsubscribe: () => void
  private readonly reaper: ReturnType<typeof setInterval>

  constructor(private readonly runtime: CenterRuntime) {
    this.unsubscribe = this.runtime.onEvent((event) => {
      if (event.type !== 'catalog') return
      for (const session of this.sessions.values()) {
        void notifyToolListChanged(session.server)
      }
    })
    this.reaper = setInterval(() => {
      const now = Date.now()
      for (const [id, session] of this.sessions) {
        if (now - session.lastActiveAt < SESSION_IDLE_MS) continue
        this.sessions.delete(id)
        void session.transport.close().catch(() => undefined)
      }
    }, REAP_INTERVAL_MS)
    this.reaper.unref?.()
  }

  /** 已建立的会话数与出口列表，供控制台展示。 */
  stats(): { sessions: number } {
    return { sessions: this.sessions.size }
  }

  /**
   * 处理一次 `/mcp/<id>` 请求。返回 false 表示这个路径不属于任何出口，
   * 调用方可以继续交给静态资源或 404。
   */
  async handle(req: http.IncomingMessage, res: http.ServerResponse, endpointId: string): Promise<boolean> {
    // 地址既可能是分组，也可能是某个 MCP 自带的出口，两者都由运行时统一解析。
    const endpoint = this.runtime.endpointById(endpointId)
    if (!endpoint || !endpoint.enabled) {
      this.reply(res, 404, { error: `${endpointId} 不存在或已停用` })
      return true
    }

    const sessionId = req.headers['mcp-session-id']
    if (typeof sessionId === 'string' && sessionId) {
      const existing = this.sessions.get(sessionId)
      if (existing && existing.endpointId === endpointId) {
        existing.lastActiveAt = Date.now()
        await existing.transport.handleRequest(req, res)
        return true
      }
      // 会话过期、跨出口复用或进程重启：让客户端重新 initialize，而不是复用不匹配的会话。
      this.reply(res, 404, { error: '会话不存在或已过期，请重新初始化' }, { 'mcp-session-id': sessionId })
      return true
    }

    if (req.method !== 'POST') {
      if (req.method === 'DELETE') {
        this.reply(res, 404, { error: '未提供 mcp-session-id' })
        return true
      }
      this.reply(res, 400, { error: '初始化 MCP 会话必须使用 POST 请求，或提供有效的 mcp-session-id' })
      return true
    }

    if (this.sessions.size >= MAX_SESSIONS) {
      this.reply(res, 503, { error: `HTTP 出口会话数已达上限（${MAX_SESSIONS}），请稍后重试` })
      return true
    }

    // 传 getter 而不是快照：会话可能活过一条新 MCP 的注册，`sources: '*'` 要跟着目录变。
    let initializedId: string | undefined
    const server = createGatewayServer(this.runtime, () => this.runtime.viewOf(endpointId))
    // 闭包在 initialize 处理时才执行，那时 transport 自身已构造完成。
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id) => {
        initializedId = id
        this.sessions.set(id, { endpointId, transport, server, lastActiveAt: Date.now() })
      }
    })
    transport.onclose = () => {
      const id = transport.sessionId ?? initializedId
      if (id) this.sessions.delete(id)
    }

    let failed = false
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res)
    } catch (error) {
      failed = true
      throw error
    } finally {
      if (failed || !initializedId || !this.sessions.has(initializedId)) {
        if (initializedId) this.sessions.delete(initializedId)
        await transport.close().catch(() => undefined)
        await server.close().catch(() => undefined)
      }
    }
    return true
  }

  dispose(): void {
    this.unsubscribe()
    clearInterval(this.reaper)
    for (const session of this.sessions.values()) {
      void session.transport.close().catch(() => undefined)
    }
    this.sessions.clear()
  }

  private reply(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
    res.end(JSON.stringify(body))
  }
}
