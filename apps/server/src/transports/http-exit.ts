import crypto from 'node:crypto'
import type http from 'node:http'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { effectiveEndpointAuth, principalAllowsEndpoint, type AuthPrincipal } from '@iss-ai/mcp-center-shared'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import { createGatewayServer, notifyToolListChanged } from '../mcp/gateway-server.js'
import type { McpOAuthServer } from '../oauth/server.js'

const MAX_SESSIONS = 200
const SESSION_IDLE_MS = 30 * 60_000
const REAP_INTERVAL_MS = 60_000

function isLocalHttpRequest(req: http.IncomingMessage): boolean {
  if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip']) {
    return false
  }
  const addr = req.socket?.remoteAddress
  if (!addr) return true
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

function extractBearerToken(req: http.IncomingMessage): string | null {
  const auth = req.headers.authorization
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim())
    if (match?.[1]?.trim()) return match[1].trim()
  }
  const apiKeyHeader = req.headers['x-api-key']
  if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim()) {
    return apiKeyHeader.trim()
  }
  return null
}

interface ExitSession {
  endpointId: string
  transport: StreamableHTTPServerTransport
  server: Server
  principal?: AuthPrincipal
  lastActiveAt: number
}

/**
 * HTTP 出口：每个出口一个 MCP 端点（`/mcp/<endpointId>`）。
 *
 * 支持三档出口认证策略（`local-open` / `required` / `none`）以及双凭证体系：
 * 1. API Key（`Authorization: Bearer mc_...` 或 `X-API-Key: mc_...`）
 * 2. MCP OAuth 2.1 Access Token（`Authorization: Bearer mco_...`）
 * 未通过认证时按 RFC 9728 返回 `WWW-Authenticate` + `resource_metadata` 提示客户端自动发起 OAuth。
 */
export class HttpExits {
  private readonly sessions = new Map<string, ExitSession>()
  private readonly unsubscribe: () => void
  private readonly reaper: ReturnType<typeof setInterval>

  constructor(
    private readonly runtime: CenterRuntime,
    private readonly oauth?: McpOAuthServer
  ) {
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
        this.runtime.clearSessionTrustedRoots(id)
        void session.transport.close().catch(() => undefined)
      }
    }, REAP_INTERVAL_MS)
    this.reaper.unref?.()
  }

  /** 已建立的会话数与出口列表，供控制台展示。 */
  stats(): { sessions: number } {
    return { sessions: this.sessions.size }
  }

  private resolvePrincipal(token: string, allowOAuth: boolean): AuthPrincipal | null {
    if (token.startsWith('mco_')) {
      if (!allowOAuth || !this.oauth) return null
      return this.oauth.verifyAccessToken(token)
    }
    const key = this.runtime.verifyApiKey(token)
    if (!key) return null
    return {
      kind: 'api-key',
      id: key.id,
      name: key.name,
      scopes: key.scopes,
      ...(key.endpoints ? { endpoints: key.endpoints } : {}),
      ...(key.tools ? { tools: key.tools } : {})
    }
  }

  private authenticate(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    endpointId: string,
    local: boolean,
    baseOrigin?: string
  ): { ok: true; principal?: AuthPrincipal } | { ok: false } {
    const endpoint = this.runtime.endpointById(endpointId)
    if (!endpoint) return { ok: false }
    const authCfg = effectiveEndpointAuth(endpoint)
    const allowOAuth = authCfg.allowOAuth !== false
    const token = extractBearerToken(req)
    const requireAuth = authCfg.mode === 'required' || (authCfg.mode === 'local-open' && !local)

    let principal: AuthPrincipal | undefined
    if (token) {
      const resolved = this.resolvePrincipal(token, allowOAuth)
      if (!resolved) {
        if (requireAuth || authCfg.mode !== 'none') {
          this.replyUnauthorized(res, endpointId, allowOAuth, baseOrigin, '无效、已过期或已吊销的访问凭证')
          return { ok: false }
        }
      } else {
        principal = resolved
      }
    } else if (requireAuth) {
      this.replyUnauthorized(
        res,
        endpointId,
        allowOAuth,
        baseOrigin,
        '访问此 MCP 出口需要携带有效凭证（Bearer API Key 或 OAuth 令牌）'
      )
      return { ok: false }
    } else if (local) {
      principal = {
        kind: 'local',
        id: 'local',
        name: 'local',
        scopes: ['read', 'invoke', 'admin']
      }
    }

    if (principal && !principalAllowsEndpoint(principal, endpointId)) {
      this.reply(
        res,
        403,
        { error: `当前凭证无权访问出口 ${endpointId}` },
        { 'www-authenticate': 'Bearer error="insufficient_scope", error_description="Endpoint not allowed"' }
      )
      return { ok: false }
    }

    return { ok: true, principal }
  }

  private replyUnauthorized(
    res: http.ServerResponse,
    endpointId: string,
    allowOAuth: boolean,
    baseOrigin: string | undefined,
    message: string
  ): void {
    const wwwAuth =
      allowOAuth && baseOrigin
        ? `Bearer realm="mcp-center", resource_metadata="${baseOrigin}/.well-known/oauth-protected-resource/mcp/${endpointId}"`
        : 'Bearer realm="mcp-center"'
    this.reply(res, 401, { error: message }, { 'www-authenticate': wwwAuth })
  }

  /**
   * 处理一次 `/mcp/<id>` 请求。返回 false 表示这个路径不属于任何出口，
   * 调用方可以继续交给静态资源或 404。
   */
  async handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    endpointId: string,
    baseOrigin?: string
  ): Promise<boolean> {
    // 地址既可能是分组，也可能是某个 MCP 自带的出口，两者都由运行时统一解析。
    const endpoint = this.runtime.endpointById(endpointId)
    if (!endpoint || !endpoint.enabled) {
      this.reply(res, 404, { error: `${endpointId} 不存在或已停用` })
      return true
    }

    const local = isLocalHttpRequest(req)
    const authResult = this.authenticate(req, res, endpointId, local, baseOrigin)
    if (!authResult.ok) return true

    const sessionId = req.headers['mcp-session-id']
    if (typeof sessionId === 'string' && sessionId) {
      const existing = this.sessions.get(sessionId)
      if (existing && existing.endpointId === endpointId) {
        if (existing.principal && authResult.principal && existing.principal.id !== authResult.principal.id) {
          this.reply(res, 403, { error: '会话凭证不匹配，请重新初始化会话' })
          return true
        }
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

    // 仅允许本机直连 HTTP 客户端通过 X-MCP-Workspace 或 ?workspace= 显式声明初始工作区。
    const headerWorkspace =
      typeof req.headers['x-mcp-workspace'] === 'string' ? req.headers['x-mcp-workspace'].trim() : ''
    const queryWorkspace = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('workspace')?.trim() ?? ''
    const initialWorkspace = local ? headerWorkspace || queryWorkspace : ''

    // 传 getter 而不是快照：会话可能活过一条新 MCP 的注册，`sources: '*'` 要跟着目录变。
    let initializedId: string | undefined
    const server = createGatewayServer(this.runtime, () => this.runtime.viewOf(endpointId), {
      clientSource: local ? 'local' : 'remote',
      sessionId: () => transport.sessionId ?? initializedId,
      initialRoots: initialWorkspace ? [initialWorkspace] : undefined,
      principal: authResult.principal
    })
    // 闭包在 initialize 处理时才执行，那时 transport 自身已构造完成。
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (id) => {
        initializedId = id
        this.sessions.set(id, {
          endpointId,
          transport,
          server,
          principal: authResult.principal,
          lastActiveAt: Date.now()
        })
      }
    })
    transport.onclose = () => {
      const id = transport.sessionId ?? initializedId
      if (id) {
        this.sessions.delete(id)
        this.runtime.clearSessionTrustedRoots(id)
      }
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
