import crypto from 'node:crypto'
import fs from 'node:fs'
import type http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { URL } from 'node:url'
import {
  normalizeApiKeyScopes,
  type ApiKeyScope,
  type AuthPrincipal,
  type OAuthGrantPublic,
  type PendingOAuthAuthorization,
  type ServerToolFilter
} from '@iss-ai/mcp-center-shared'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import { readBody } from '../console/body.js'

const ACCESS_TOKEN_TTL_MS = 60 * 60_000 // 1 hour
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60_000 // 30 days
const AUTH_CODE_TTL_MS = 2 * 60_000 // 2 minutes
const PENDING_AUTH_TTL_MS = 5 * 60_000 // 5 minutes
const SUPPORTED_SCOPES: readonly ApiKeyScope[] = ['read', 'invoke', 'admin']

interface StoredClient {
  clientId: string
  clientName: string
  redirectUris: string[]
  createdAt: string
}

interface StoredGrant {
  id: string
  clientId: string
  clientName: string
  scopes: ApiKeyScope[]
  endpoints?: string[]
  tools?: ServerToolFilter
  accessTokenHash: string
  refreshTokenHash: string
  createdAt: string
  expiresAt: string
  refreshExpiresAt: string
  lastUsedAt?: string
  revokedAt?: string
}

interface OAuthServerFile {
  clients: Record<string, StoredClient>
  grants: StoredGrant[]
}

interface PendingAuth {
  id: string
  csrfToken: string
  clientId: string
  clientName: string
  redirectUri: string
  state?: string
  codeChallenge: string
  codeChallengeMethod: 'S256'
  scopes: ApiKeyScope[]
  endpoints?: string[]
  resource?: string
  createdAt: string
  expiresAt: string
}

interface IssuedCode {
  code: string
  clientId: string
  clientName: string
  redirectUri: string
  codeChallenge: string
  scopes: ApiKeyScope[]
  endpoints?: string[]
  tools?: ServerToolFilter
  expiresAt: number
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function pkceS256(verifier: string): string {
  return crypto.createHash('sha256').update(verifier).digest('base64url')
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
  } catch {
    return false
  }
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function parseScopes(raw?: string | null): ApiKeyScope[] {
  if (!raw?.trim()) return ['read', 'invoke']
  const parts = raw
    .trim()
    .split(/\s+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  return normalizeApiKeyScopes(parts, ['read', 'invoke'])
}

function extractEndpointFromResource(resource?: string | null): string | undefined {
  if (!resource) return undefined
  try {
    const parsed = new URL(resource)
    const match = /^\/mcp\/([a-z][a-z0-9-]{1,31})\/?$/.exec(parsed.pathname)
    if (match?.[1]) return match[1]
    if (parsed.pathname === '/mcp' || parsed.pathname === '/mcp/') {
      const ep = parsed.searchParams.get('endpoint')?.trim()
      if (ep && /^[a-z][a-z0-9-]{1,31}$/.test(ep)) return ep
    }
    return undefined
  } catch {
    return undefined
  }
}

function isValidRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri)
    if (parsed.protocol === 'https:') return true
    if (parsed.protocol === 'http:') {
      return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]'
    }
    // 支持桌面端/IDE 自定义协议回调（如 cursor://, vscode:// 等）
    return (
      /^[a-z][a-z0-9+.-]*:$/.test(parsed.protocol) && !['javascript:', 'data:', 'vbscript:'].includes(parsed.protocol)
    )
  } catch {
    return false
  }
}

interface ResolvedPendingRedirect {
  token: string
  redirectUrl: string
  expiresAt: number
}

function isLocalOAuthRequest(req: http.IncomingMessage): boolean {
  if (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['x-real-ip']) {
    return false
  }
  const addr = req.socket?.remoteAddress
  if (!addr) return true
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

export interface McpOAuthServerOptions {
  filePath?: string
}

/**
 * 轻量级内置 MCP OAuth 2.1 + PKCE 授权服务器。
 *
 * 覆盖 RFC 9728（Protected Resource Metadata）、RFC 8414（Authorization Server Metadata）、
 * RFC 7591（Dynamic Client Registration）、Authorization Code + PKCE (S256)、
 * Refresh Token 轮换以及 RFC 7009 Token Revocation。
 */
export class McpOAuthServer {
  readonly filePath: string
  private state: OAuthServerFile | null = null
  private readonly pending = new Map<string, PendingAuth>()
  private readonly codes = new Map<string, IssuedCode>()
  private readonly resolvedRedirects = new Map<string, ResolvedPendingRedirect>()

  constructor(
    private readonly runtime: CenterRuntime,
    options?: McpOAuthServerOptions
  ) {
    this.filePath = options?.filePath ?? path.join(os.homedir(), '.mcp-center', 'secrets', 'oauth-server.json')
  }

  private load(): OAuthServerFile {
    if (this.state) return this.state
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
        if (parsed && typeof parsed === 'object') {
          this.state = {
            clients: parsed.clients && typeof parsed.clients === 'object' ? parsed.clients : {},
            grants: Array.isArray(parsed.grants) ? parsed.grants : []
          }
          return this.state
        }
      }
    } catch {
      // ignore corrupted file
    }
    this.state = { clients: {}, grants: [] }
    return this.state
  }

  private save(): void {
    const data = this.load()
    const dir = path.dirname(this.filePath)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = `${this.filePath}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.filePath)
    try {
      fs.chmodSync(this.filePath, 0o600)
    } catch {
      // ignore
    }
  }

  private pruneExpired(): void {
    const now = Date.now()
    for (const [id, item] of this.pending) {
      if (Date.parse(item.expiresAt) <= now) this.pending.delete(id)
    }
    for (const [code, item] of this.codes) {
      if (item.expiresAt <= now) this.codes.delete(code)
    }
    for (const [id, item] of this.resolvedRedirects) {
      if (item.expiresAt <= now) this.resolvedRedirects.delete(id)
    }
  }

  /** 校验 OAuth Access Token（`mco_...`），返回调用主体。 */
  verifyAccessToken(token: string, now = Date.now()): AuthPrincipal | null {
    const trimmed = token.trim()
    if (!trimmed.startsWith('mco_')) return null
    const digest = sha256Hex(trimmed)
    const data = this.load()
    for (const grant of data.grants) {
      if (grant.revokedAt) continue
      if (Date.parse(grant.expiresAt) <= now) continue
      if (safeEqual(grant.accessTokenHash, digest)) {
        grant.lastUsedAt = new Date(now).toISOString()
        this.save()
        return {
          kind: 'oauth',
          id: grant.id,
          name: grant.clientName,
          scopes: grant.scopes,
          ...(grant.endpoints ? { endpoints: grant.endpoints } : {}),
          ...(grant.tools ? { tools: grant.tools } : {})
        }
      }
    }
    return null
  }

  listGrants(): OAuthGrantPublic[] {
    const data = this.load()
    return data.grants
      .filter((grant) => !grant.revokedAt)
      .map((grant) => ({
        id: grant.id,
        clientId: grant.clientId,
        clientName: grant.clientName,
        scopes: grant.scopes,
        ...(grant.endpoints ? { endpoints: grant.endpoints } : {}),
        ...(grant.tools ? { tools: grant.tools } : {}),
        createdAt: grant.createdAt,
        expiresAt: grant.expiresAt,
        ...(grant.lastUsedAt ? { lastUsedAt: grant.lastUsedAt } : {})
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  updateGrant(
    id: string,
    patch: { scopes?: ApiKeyScope[]; endpoints?: string[] | null; tools?: ServerToolFilter | null }
  ): OAuthGrantPublic | null {
    const data = this.load()
    const grant = data.grants.find((item) => item.id === id && !item.revokedAt)
    if (!grant) return null
    if (patch.scopes && patch.scopes.length > 0) grant.scopes = patch.scopes
    if (patch.endpoints === null) delete grant.endpoints
    else if (patch.endpoints !== undefined) {
      if (patch.endpoints.length > 0) grant.endpoints = patch.endpoints
      else delete grant.endpoints
    }
    if (patch.tools === null) delete grant.tools
    else if (patch.tools !== undefined) {
      if (patch.tools.allow?.length || patch.tools.deny?.length) grant.tools = patch.tools
      else delete grant.tools
    }
    this.save()
    this.runtime.logger.log({
      level: 'audit',
      tool: 'oauth',
      operation: 'write',
      message: `已更新 OAuth 授权权限：${grant.clientName}`
    })
    return {
      id: grant.id,
      clientId: grant.clientId,
      clientName: grant.clientName,
      scopes: grant.scopes,
      ...(grant.endpoints ? { endpoints: grant.endpoints } : {}),
      ...(grant.tools ? { tools: grant.tools } : {}),
      createdAt: grant.createdAt,
      expiresAt: grant.expiresAt,
      ...(grant.lastUsedAt ? { lastUsedAt: grant.lastUsedAt } : {})
    }
  }

  revokeGrant(id: string): boolean {
    const data = this.load()
    const grant = data.grants.find((item) => item.id === id && !item.revokedAt)
    if (!grant) return false
    grant.revokedAt = new Date().toISOString()
    this.save()
    this.runtime.logger.log({
      level: 'audit',
      tool: 'oauth',
      operation: 'write',
      message: `已吊销 OAuth 授权：${grant.clientName}`
    })
    return true
  }

  listPending(): PendingOAuthAuthorization[] {
    this.pruneExpired()
    return [...this.pending.values()].map((item) => ({
      id: item.id,
      clientId: item.clientId,
      clientName: item.clientName,
      redirectUri: item.redirectUri,
      scopes: item.scopes,
      ...(item.endpoints ? { endpoints: item.endpoints } : {}),
      createdAt: item.createdAt,
      expiresAt: item.expiresAt
    }))
  }

  resolvePending(
    id: string,
    decision: 'approve' | 'deny',
    overrideEndpoints?: string[] | null,
    override?: { scopes?: ApiKeyScope[]; tools?: ServerToolFilter }
  ): { redirectUrl: string } | null {
    this.pruneExpired()
    const pending = this.pending.get(id)
    if (!pending) return null
    this.pending.delete(id)

    const target = new URL(pending.redirectUri)
    if (decision !== 'approve') {
      target.searchParams.set('error', 'access_denied')
      target.searchParams.set('error_description', 'User denied the authorization request')
      if (pending.state) target.searchParams.set('state', pending.state)
      const redirectUrl = target.toString()
      this.resolvedRedirects.set(id, {
        token: pending.csrfToken,
        redirectUrl,
        expiresAt: Date.now() + AUTH_CODE_TTL_MS
      })
      return { redirectUrl }
    }

    const code = `mcc_${crypto.randomBytes(24).toString('base64url')}`
    const endpoints =
      overrideEndpoints === undefined
        ? pending.endpoints
        : overrideEndpoints && overrideEndpoints.length > 0
          ? overrideEndpoints
          : undefined
    const scopes = override?.scopes && override.scopes.length > 0 ? override.scopes : pending.scopes
    const tools =
      override?.tools && (override.tools.allow?.length || override.tools.deny?.length) ? override.tools : undefined
    this.codes.set(code, {
      code,
      clientId: pending.clientId,
      clientName: pending.clientName,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      scopes,
      ...(endpoints ? { endpoints } : {}),
      ...(tools ? { tools } : {}),
      expiresAt: Date.now() + AUTH_CODE_TTL_MS
    })

    target.searchParams.set('code', code)
    if (pending.state) target.searchParams.set('state', pending.state)
    const redirectUrl = target.toString()
    this.resolvedRedirects.set(id, {
      token: pending.csrfToken,
      redirectUrl,
      expiresAt: Date.now() + AUTH_CODE_TTL_MS
    })
    return { redirectUrl }
  }

  /**
   * 处理通过中继（Relay）透传进来的公网 OAuth 2.1 / Well-Known HTTP 请求。
   * 所有经中继进入的请求均强制视作非本机来源，防止远程自审批。
   */
  async handleRelayHttpRequest(input: {
    method: string
    path: string
    headers?: Record<string, string>
    body?: string
    publicOrigin: string
    pathPrefix?: string
  }): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const publicOrigin = input.publicOrigin.replace(/\/$/, '')
    const pathPrefix = input.pathPrefix ?? ''
    const issuerOrigin = `${publicOrigin}${pathPrefix}`
    const url = new URL(input.path, publicOrigin)
    const stream = Readable.from(input.body ? [Buffer.from(input.body, 'utf8')] : [])
    const req = Object.assign(stream, {
      method: input.method.toUpperCase(),
      url: input.path,
      headers: { ...(input.headers ?? {}), 'x-forwarded-for': 'relay' },
      socket: {}
    }) as unknown as http.IncomingMessage

    let statusCode = 404
    const resHeaders: Record<string, string> = {}
    const chunks: string[] = []
    const res = {
      writeHead(status: number, headers?: Record<string, string | number | string[]>) {
        statusCode = status
        if (headers) {
          for (const [k, v] of Object.entries(headers)) {
            resHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v)
          }
        }
        return res
      },
      end(chunk?: string | Buffer) {
        if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk))
        return res
      }
    } as unknown as http.ServerResponse

    const handled = await this.handlePublicRequest(req, res, url, issuerOrigin, { pathPrefix, publicOrigin })
    if (!handled) {
      return {
        status: 404,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ error: 'not found' })
      }
    }
    return { status: statusCode, headers: resHeaders, body: chunks.join('') }
  }

  /**
   * 统一处理公开 OAuth 与 Well-Known 端点。
   * 返回 `true` 表示请求已被处理。
   */
  async handlePublicRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    baseOrigin: string,
    options?: { pathPrefix?: string; publicOrigin?: string }
  ): Promise<boolean> {
    const pathname = url.pathname
    const pathPrefix = options?.pathPrefix ?? ''
    const publicOrigin = (options?.publicOrigin ?? baseOrigin).replace(/\/$/, '')

    // RFC 9728: Protected Resource Metadata
    if (
      req.method === 'GET' &&
      (pathname === '/.well-known/oauth-protected-resource' ||
        pathname.startsWith('/.well-known/oauth-protected-resource/'))
    ) {
      const suffix = pathname.slice('/.well-known/oauth-protected-resource'.length)
      let resource: string
      if (pathPrefix.startsWith('/c/')) {
        const channel = pathPrefix.slice(3)
        const ep = url.searchParams.get('endpoint')?.trim()
        resource = ep
          ? `${publicOrigin}/mcp?channel=${encodeURIComponent(channel)}&endpoint=${encodeURIComponent(ep)}`
          : `${publicOrigin}/mcp?channel=${encodeURIComponent(channel)}`
      } else {
        resource = suffix && suffix !== '/' ? `${publicOrigin}${suffix}${url.search}` : publicOrigin
      }
      this.sendJson(res, 200, {
        resource,
        authorization_servers: [baseOrigin],
        bearer_methods_supported: ['header'],
        scopes_supported: [...SUPPORTED_SCOPES]
      })
      return true
    }

    // RFC 8414: Authorization Server Metadata
    if (req.method === 'GET' && pathname === '/.well-known/oauth-authorization-server') {
      this.sendJson(res, 200, {
        issuer: baseOrigin,
        authorization_endpoint: `${baseOrigin}/oauth/authorize`,
        token_endpoint: `${baseOrigin}/oauth/token`,
        registration_endpoint: `${baseOrigin}/oauth/register`,
        revocation_endpoint: `${baseOrigin}/oauth/revoke`,
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
        scopes_supported: [...SUPPORTED_SCOPES]
      })
      return true
    }

    // RFC 7591: Dynamic Client Registration
    if (req.method === 'POST' && pathname === '/oauth/register') {
      await this.handleRegister(req, res)
      return true
    }

    // Authorization Status Polling Endpoint (for non-local waiting page)
    if (req.method === 'GET' && pathname === '/oauth/authorize/status') {
      this.handleAuthorizeStatus(res, url)
      return true
    }

    // Authorization Endpoint (local: HTML consent page + POST; remote: read-only waiting page, console-only approval)
    if (pathname === '/oauth/authorize') {
      if (req.method === 'GET') {
        this.handleAuthorizeGet(req, res, url, pathPrefix)
        return true
      }
      if (req.method === 'POST') {
        await this.handleAuthorizePost(req, res)
        return true
      }
    }

    // Token Endpoint (authorization_code + refresh_token)
    if (req.method === 'POST' && pathname === '/oauth/token') {
      await this.handleToken(req, res)
      return true
    }

    // Token Revocation (RFC 7009)
    if (req.method === 'POST' && pathname === '/oauth/revoke') {
      await this.handleRevoke(req, res)
      return true
    }

    // Upstream MCP OAuth callback
    if (req.method === 'GET' && pathname === '/oauth/upstream/callback') {
      await this.handleUpstreamCallback(res, url)
      return true
    }

    return false
  }

  private async handleRegister(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let body: Record<string, unknown>
    try {
      const raw = await readBody(req)
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    } catch {
      this.sendJson(res, 400, { error: 'invalid_client_metadata', error_description: 'Invalid JSON body' })
      return
    }

    const redirectUris = Array.isArray(body.redirect_uris)
      ? body.redirect_uris.filter((item): item is string => typeof item === 'string' && isValidRedirectUri(item))
      : []
    if (redirectUris.length === 0) {
      this.sendJson(res, 400, {
        error: 'invalid_redirect_uri',
        error_description: 'At least one valid redirect_uri is required'
      })
      return
    }

    const clientName =
      typeof body.client_name === 'string' && body.client_name.trim()
        ? body.client_name.trim().slice(0, 80)
        : 'MCP Client'
    const clientId = `mcpc_${crypto.randomBytes(12).toString('base64url')}`
    const data = this.load()
    data.clients[clientId] = {
      clientId,
      clientName,
      redirectUris,
      createdAt: new Date().toISOString()
    }
    this.save()

    this.sendJson(res, 201, {
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code']
    })
  }

  private handleAuthorizeStatus(res: http.ServerResponse, url: URL): void {
    this.pruneExpired()
    const id = url.searchParams.get('id')?.trim() ?? ''
    const token = url.searchParams.get('token')?.trim() ?? ''
    if (!id || !token) {
      this.sendJson(res, 400, { error: 'Missing id or token' })
      return
    }
    const pending = this.pending.get(id)
    if (pending) {
      if (!safeEqual(pending.csrfToken, token)) {
        this.sendJson(res, 403, { error: 'Invalid status token' })
        return
      }
      this.sendJson(res, 200, { status: 'pending' })
      return
    }
    const resolved = this.resolvedRedirects.get(id)
    if (resolved) {
      if (!safeEqual(resolved.token, token)) {
        this.sendJson(res, 403, { error: 'Invalid status token' })
        return
      }
      this.resolvedRedirects.delete(id)
      this.sendJson(res, 200, { status: 'resolved', redirectUrl: resolved.redirectUrl })
      return
    }
    this.sendJson(res, 200, { status: 'expired' })
  }

  private handleAuthorizeGet(req: http.IncomingMessage, res: http.ServerResponse, url: URL, pathPrefix = ''): void {
    this.pruneExpired()
    const responseType = url.searchParams.get('response_type')
    const clientId = url.searchParams.get('client_id')?.trim() ?? ''
    const redirectUri = url.searchParams.get('redirect_uri')?.trim() ?? ''
    const state = url.searchParams.get('state') ?? undefined
    const codeChallenge = url.searchParams.get('code_challenge')?.trim() ?? ''
    const codeChallengeMethod = url.searchParams.get('code_challenge_method')?.trim() ?? ''
    const scopeRaw = url.searchParams.get('scope')
    const resource = url.searchParams.get('resource')

    if (responseType !== 'code') {
      this.sendHtml(res, 400, this.renderErrorPage('Unsupported response_type (expected code)'))
      return
    }
    if (!clientId || !redirectUri || !isValidRedirectUri(redirectUri)) {
      this.sendHtml(res, 400, this.renderErrorPage('Missing or invalid client_id / redirect_uri'))
      return
    }
    if (!codeChallenge || codeChallengeMethod !== 'S256') {
      this.sendHtml(res, 400, this.renderErrorPage('OAuth 2.1 requires PKCE with code_challenge_method=S256'))
      return
    }

    const data = this.load()
    const registered = data.clients[clientId]
    if (registered && !registered.redirectUris.includes(redirectUri)) {
      this.sendHtml(res, 400, this.renderErrorPage('redirect_uri does not match registered client'))
      return
    }

    const clientName = registered?.clientName ?? clientId
    const scopes = parseScopes(scopeRaw)
    const resourceEndpoint = extractEndpointFromResource(resource)
    const now = Date.now()
    const pending: PendingAuth = {
      id: crypto.randomUUID(),
      csrfToken: crypto.randomBytes(16).toString('base64url'),
      clientId,
      clientName,
      redirectUri,
      state,
      codeChallenge,
      codeChallengeMethod: 'S256',
      scopes,
      ...(resourceEndpoint ? { endpoints: [resourceEndpoint] } : {}),
      ...(resource ? { resource } : {}),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + PENDING_AUTH_TTL_MS).toISOString()
    }
    this.pending.set(pending.id, pending)

    if (!isLocalOAuthRequest(req)) {
      this.sendHtml(res, 200, this.renderRemoteWaitingPage(pending, pathPrefix))
      return
    }

    this.sendHtml(res, 200, this.renderConsentPage(pending))
  }

  private async handleAuthorizePost(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!isLocalOAuthRequest(req)) {
      this.sendHtml(
        res,
        403,
        this.renderErrorPage(
          '非本机来源禁止直接提交授权，请在本机 MCP Center 控制台「连接与 API → 凭证与授权」中审批。'
        )
      )
      return
    }
    const raw = await readBody(req)
    const form = new URLSearchParams(raw)
    const id = form.get('request_id') ?? ''
    const csrf = form.get('csrf_token') ?? ''
    const decision = form.get('decision') === 'approve' ? 'approve' : 'deny'
    const selectedEndpoints = form.getAll('endpoint').filter(Boolean)
    const selectedScopes = form.getAll('scope').filter(Boolean)
    const parsePatterns = (val: string | null): string[] =>
      (val ?? '')
        .split(/[,\n]+/)
        .map((item) => item.trim())
        .filter(Boolean)
    const allowPatterns = parsePatterns(form.get('tools_allow'))
    const denyPatterns = parsePatterns(form.get('tools_deny'))

    const pending = this.pending.get(id)
    if (!pending || !safeEqual(pending.csrfToken, csrf)) {
      this.sendHtml(res, 400, this.renderErrorPage('授权请求已过期或校验失败，请重新发起授权。'))
      return
    }

    const enabledEndpoints = this.runtime.endpointSummaries().filter((ep) => ep.enabled)
    const overrideEndpoints =
      enabledEndpoints.length === 0
        ? undefined
        : selectedEndpoints.length > 0 && selectedEndpoints.length < enabledEndpoints.length
          ? selectedEndpoints
          : null
    const scopes = selectedScopes.length > 0 ? normalizeApiKeyScopes(selectedScopes, pending.scopes) : pending.scopes
    const tools: ServerToolFilter | undefined =
      allowPatterns.length > 0 || denyPatterns.length > 0
        ? {
            ...(allowPatterns.length > 0 ? { allow: allowPatterns } : {}),
            ...(denyPatterns.length > 0 ? { deny: denyPatterns } : {})
          }
        : undefined

    const resolved = this.resolvePending(id, decision, overrideEndpoints, { scopes, tools })
    if (!resolved) {
      this.sendHtml(res, 400, this.renderErrorPage('授权请求已过期，请重新发起授权。'))
      return
    }
    res.writeHead(302, { location: resolved.redirectUrl })
    res.end()
  }

  private async handleToken(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    this.pruneExpired()
    const raw = await readBody(req)
    const contentType = String(req.headers['content-type'] ?? '').toLowerCase()
    let params: URLSearchParams
    if (contentType.includes('application/json')) {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        params = new URLSearchParams()
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string') params.set(k, v)
        }
      } catch {
        this.sendJson(res, 400, { error: 'invalid_request', error_description: 'Invalid JSON' })
        return
      }
    } else {
      params = new URLSearchParams(raw)
    }

    const grantType = params.get('grant_type')
    if (grantType === 'authorization_code') {
      const code = params.get('code')?.trim() ?? ''
      const redirectUri = params.get('redirect_uri')?.trim() ?? ''
      const clientId = params.get('client_id')?.trim() ?? ''
      const codeVerifier = params.get('code_verifier')?.trim() ?? ''

      const issued = this.codes.get(code)
      if (!issued) {
        this.sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid or expired authorization code' })
        return
      }
      this.codes.delete(code)

      if (issued.clientId !== clientId || issued.redirectUri !== redirectUri) {
        this.sendJson(res, 400, { error: 'invalid_grant', error_description: 'client_id or redirect_uri mismatch' })
        return
      }
      if (!codeVerifier || !safeEqual(pkceS256(codeVerifier), issued.codeChallenge)) {
        this.sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed' })
        return
      }

      const accessToken = `mco_${crypto.randomBytes(24).toString('base64url')}`
      const refreshToken = `mcr_${crypto.randomBytes(24).toString('base64url')}`
      const now = Date.now()
      const grant: StoredGrant = {
        id: crypto.randomUUID(),
        clientId: issued.clientId,
        clientName: issued.clientName,
        scopes: issued.scopes,
        ...(issued.endpoints ? { endpoints: issued.endpoints } : {}),
        ...(issued.tools ? { tools: issued.tools } : {}),
        accessTokenHash: sha256Hex(accessToken),
        refreshTokenHash: sha256Hex(refreshToken),
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + ACCESS_TOKEN_TTL_MS).toISOString(),
        refreshExpiresAt: new Date(now + REFRESH_TOKEN_TTL_MS).toISOString()
      }
      const data = this.load()
      data.grants.push(grant)
      this.save()

      this.runtime.logger.log({
        level: 'audit',
        tool: 'oauth',
        operation: 'write',
        message: `颁发 OAuth 令牌给客户端：${grant.clientName}（scopes: ${grant.scopes.join(', ')}）`
      })

      this.sendJson(res, 200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
        refresh_token: refreshToken,
        scope: grant.scopes.join(' ')
      })
      return
    }

    if (grantType === 'refresh_token') {
      const refreshToken = params.get('refresh_token')?.trim() ?? ''
      if (!refreshToken.startsWith('mcr_')) {
        this.sendJson(res, 400, { error: 'invalid_grant', error_description: 'Invalid refresh_token' })
        return
      }
      const digest = sha256Hex(refreshToken)
      const data = this.load()
      const now = Date.now()
      const grant = data.grants.find(
        (item) => !item.revokedAt && Date.parse(item.refreshExpiresAt) > now && safeEqual(item.refreshTokenHash, digest)
      )
      if (!grant) {
        this.sendJson(res, 400, { error: 'invalid_grant', error_description: 'Refresh token expired or revoked' })
        return
      }
      const nextAccess = `mco_${crypto.randomBytes(24).toString('base64url')}`
      const nextRefresh = `mcr_${crypto.randomBytes(24).toString('base64url')}`
      grant.accessTokenHash = sha256Hex(nextAccess)
      grant.refreshTokenHash = sha256Hex(nextRefresh)
      grant.expiresAt = new Date(now + ACCESS_TOKEN_TTL_MS).toISOString()
      grant.refreshExpiresAt = new Date(now + REFRESH_TOKEN_TTL_MS).toISOString()
      grant.lastUsedAt = new Date(now).toISOString()
      this.save()

      this.sendJson(res, 200, {
        access_token: nextAccess,
        token_type: 'Bearer',
        expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
        refresh_token: nextRefresh,
        scope: grant.scopes.join(' ')
      })
      return
    }

    this.sendJson(res, 400, { error: 'unsupported_grant_type' })
  }

  private async handleRevoke(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const raw = await readBody(req)
    const params = new URLSearchParams(raw)
    const token = params.get('token')?.trim() ?? ''
    if (token) {
      const digest = sha256Hex(token)
      const data = this.load()
      for (const grant of data.grants) {
        if (grant.revokedAt) continue
        if (safeEqual(grant.accessTokenHash, digest) || safeEqual(grant.refreshTokenHash, digest)) {
          grant.revokedAt = new Date().toISOString()
          this.save()
          break
        }
      }
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: true }))
  }

  private async handleUpstreamCallback(res: http.ServerResponse, url: URL): Promise<void> {
    const error = url.searchParams.get('error')
    if (error) {
      const desc = url.searchParams.get('error_description') ?? error
      this.sendHtml(res, 400, this.renderErrorPage(`上游 OAuth 授权失败：${desc}`))
      return
    }
    const code = url.searchParams.get('code')?.trim() ?? ''
    const state = url.searchParams.get('state')?.trim() ?? ''
    if (!code || !state) {
      this.sendHtml(res, 400, this.renderErrorPage('缺少 OAuth 回调参数 code 或 state'))
      return
    }
    try {
      const { serverId } = await this.runtime.completeServerOAuth(state, code)
      this.sendHtml(
        res,
        200,
        `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>OAuth 授权完成</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{background:#1e293b;border:1px solid #334155;border-radius:14px;padding:28px 32px;max-width:420px;text-align:center}
h1{font-size:18px;margin:0 0 8px}p{color:#94a3b8;font-size:14px;margin:0 0 16px}
button{background:#3b82f6;color:#fff;border:0;border-radius:8px;padding:8px 18px;font-size:14px;cursor:pointer}</style></head>
<body><div class="card"><h1>授权成功</h1><p>上游 MCP「${escapeHtml(serverId)}」已完成 OAuth 授权并正在刷新工具列表，你可以关闭此窗口。</p>
<button onclick="window.close()">关闭窗口</button></div>
<script>if(window.opener){window.opener.postMessage({type:'mcp-center-oauth-done',serverId:${JSON.stringify(serverId)}},'*')}</script></body></html>`
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.sendHtml(res, 400, this.renderErrorPage(`上游 OAuth 令牌交换失败：${msg}`))
    }
  }

  private renderConsentPage(pending: PendingAuth): string {
    const endpoints = this.runtime.endpointSummaries().filter((ep) => ep.enabled)
    const defaultSet = new Set(pending.endpoints ?? [])
    const endpointOptions = endpoints
      .map((ep) => {
        const checked = defaultSet.size === 0 || defaultSet.has(ep.id) ? 'checked' : ''
        return `<label class="opt"><input type="checkbox" name="endpoint" value="${escapeHtml(ep.id)}" ${checked}> <span><strong>${escapeHtml(ep.name)}</strong> <code>/mcp/${escapeHtml(ep.id)}</code></span></label>`
      })
      .join('')
    const scopeLabels: Record<ApiKeyScope, string> = {
      read: 'read（只读查看）',
      invoke: 'invoke（调用工具）',
      admin: 'admin（管理配置）'
    }
    const scopeOptions = SUPPORTED_SCOPES.map((scope) => {
      const checked = pending.scopes.includes(scope) ? 'checked' : ''
      return `<label class="opt"><input type="checkbox" name="scope" value="${scope}" ${checked}> <span>${escapeHtml(scopeLabels[scope])}</span></label>`
    }).join('')

    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>MCP Center 授权确认</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px}
.card{background:#1e293b;border:1px solid #334155;border-radius:16px;padding:28px;max-width:480px;width:100%;box-shadow:0 20px 45px rgba(0,0,0,.35)}
h1{font-size:18px;margin:0 0 6px}p.sub{color:#94a3b8;font-size:13px;margin:0 0 18px}
.section{margin:14px 0;padding:12px 14px;background:#0f172a;border:1px solid #334155;border-radius:10px}
.label{font-size:12px;color:#94a3b8;margin-bottom:6px}
.opt{display:flex;align-items:center;gap:8px;padding:4px 0;font-size:13px;cursor:pointer}
.opt code{color:#94a3b8;font-size:12px}
details summary{font-size:12px;color:#94a3b8;cursor:pointer;user-select:none}
input[type=text]{width:100%;box-sizing:border-box;margin-top:6px;padding:7px 10px;border-radius:6px;border:1px solid #334155;background:#1e293b;color:#f8fafc;font-size:12px;font-family:monospace}
.actions{display:flex;gap:10px;margin-top:20px}
button{flex:1;border:0;border-radius:8px;padding:10px 14px;font-size:14px;font-weight:600;cursor:pointer}
.approve{background:#2563eb;color:#fff}.deny{background:#334155;color:#e2e8f0}</style></head>
<body><form class="card" method="POST" action="/oauth/authorize">
<input type="hidden" name="request_id" value="${escapeHtml(pending.id)}">
<input type="hidden" name="csrf_token" value="${escapeHtml(pending.csrfToken)}">
<h1>授权应用访问 MCP Center</h1>
<p class="sub">客户端 <strong>${escapeHtml(pending.clientName)}</strong> 请求访问你的 MCP 出口。</p>
<div class="section"><div class="label">授予权限范围</div>${scopeOptions}</div>
${endpoints.length > 0 ? `<div class="section"><div class="label">允许访问的出口（全选即不限制）</div>${endpointOptions}</div>` : ''}
<div class="section"><details><summary>高级：按工具过滤（可选）</summary>
<input type="text" name="tools_allow" placeholder="仅允许（逗号分隔，如 files__*, git__status）">
<input type="text" name="tools_deny" placeholder="禁止工具（逗号分隔，如 shell__exec）">
</details></div>
<div class="actions">
<button type="submit" name="decision" value="deny" class="deny">拒绝</button>
<button type="submit" name="decision" value="approve" class="approve">允许访问</button>
</div></form></body></html>`
  }

  private renderRemoteWaitingPage(pending: PendingAuth, pathPrefix = ''): string {
    const statusUrl = `${pathPrefix}/oauth/authorize/status?id=${encodeURIComponent(pending.id)}&token=${encodeURIComponent(pending.csrfToken)}`
    const scopeBadges = pending.scopes.map((scope) => `<code>${escapeHtml(scope)}</code>`).join(' ')
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>等待本机机主审批 · MCP Center</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px}
.card{background:#1e293b;border:1px solid #334155;border-radius:16px;padding:28px;max-width:480px;width:100%;box-shadow:0 20px 45px rgba(0,0,0,.35)}
h1{font-size:18px;margin:0 0 8px}p{color:#cbd5e1;font-size:13px;line-height:1.6;margin:0 0 12px}
.box{margin:14px 0;padding:12px 14px;background:#0f172a;border:1px solid #334155;border-radius:10px;font-size:12px;color:#94a3b8}
code{background:#1e293b;border:1px solid #334155;border-radius:5px;padding:2px 6px;color:#e2e8f0}
.status{color:#fbbf24;font-weight:600;margin-top:12px}</style></head>
<body><div class="card">
<h1>等待本机机主审批</h1>
<p>客户端 <strong>${escapeHtml(pending.clientName)}</strong> 正在请求访问 MCP Center。</p>
<div class="box"><div>申请权限：${scopeBadges}</div><div style="margin-top:6px">为防止远程越权自审批，非本机页面无法直接批准授权。请在本机 MCP Center 控制台的 <strong>「连接与 API → 凭证与授权 → 待审批 OAuth 授权请求」</strong> 中配置权限并点击批准。</div></div>
<p id="status" class="status">正在等待本机审批…</p>
</div>
<script>(function(){var url=${JSON.stringify(statusUrl)};var el=document.getElementById('status');function poll(){fetch(url,{cache:'no-store'}).then(function(r){return r.json()}).then(function(d){if(d.status==='resolved'&&d.redirectUrl){el.textContent='审批已完成，正在跳转…';window.location.href=d.redirectUrl;return}if(d.status==='expired'){el.textContent='授权请求已过期，请重新发起授权。';return}setTimeout(poll,1500)}).catch(function(){setTimeout(poll,2500)})}setTimeout(poll,1500)})()</script></body></html>`
  }

  private renderErrorPage(message: string): string {
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>OAuth 错误</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{background:#1e293b;border:1px solid #7f1d1d;border-radius:14px;padding:24px 28px;max-width:420px;text-align:center}
h1{font-size:17px;color:#fca5a5;margin:0 0 8px}p{color:#cbd5e1;font-size:14px;margin:0}</style></head>
<body><div class="card"><h1>授权未能完成</h1><p>${escapeHtml(message)}</p></div></body></html>`
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    })
    res.end(JSON.stringify(body))
  }

  private sendHtml(res: http.ServerResponse, status: number, html: string): void {
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store'
    })
    res.end(html)
  }
}
