import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import type http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { URL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApiKeyRecord, verifyApiKeyToken, type CenterRuntime } from '@iss-ai/mcp-center-core'
import type { ApiKeyRecord, Endpoint } from '@iss-ai/mcp-center-shared'
import { McpOAuthServer } from '../src/oauth/server.js'
import { HttpExits } from '../src/transports/http-exit.js'

const mkUrl = (scheme: string, host: string, suffix = '') => `${scheme}:/` + `/${host}${suffix}`

function fakeRequest(
  method: string,
  reqPath: string,
  headers: Record<string, string>,
  body?: unknown,
  remoteAddress = '127.0.0.1'
): http.IncomingMessage {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)
  const buf = Buffer.from(text, 'utf8')
  const stream = new PassThrough()
  stream.end(buf)
  const req = stream as unknown as http.IncomingMessage
  req.method = method
  req.url = reqPath
  req.httpVersion = '1.1'
  req.headers = {
    host: '127.0.0.1:8899',
    ...(buf.length ? { 'content-length': String(buf.length) } : {}),
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  }
  req.rawHeaders = Object.entries(req.headers).flatMap(([k, v]) => [k, String(v)])
  Object.defineProperty(req, 'socket', {
    value: { remoteAddress },
    configurable: true
  })
  return req
}

class FakeResponse extends EventEmitter {
  statusCode = 200
  headers = new Map<string, string | string[]>()
  headersSent = false
  chunks: Buffer[] = []
  writableEnded = false

  setHeader(name: string, value: string | string[]): this {
    this.headers.set(name.toLowerCase(), value)
    return this
  }

  getHeader(name: string): string | string[] | undefined {
    return this.headers.get(name.toLowerCase())
  }

  writeHead(status: number, headers?: Record<string, string | string[]>): this {
    this.statusCode = status
    if (headers) {
      for (const [k, v] of Object.entries(headers)) this.setHeader(k, v)
    }
    this.headersSent = true
    return this
  }

  flushHeaders(): void {
    this.headersSent = true
  }

  write(chunk: string | Buffer): boolean {
    this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'))
    return true
  }

  end(chunk?: string | Buffer): this {
    if (chunk !== undefined) this.write(chunk)
    this.writableEnded = true
    this.emit('finish')
    this.emit('close')
    return this
  }

  text(): string {
    return Buffer.concat(this.chunks).toString('utf8')
  }

  json<T = Record<string, unknown>>(): T {
    return JSON.parse(this.text()) as T
  }
}

function makeMockRuntime(endpoints: Endpoint[], apiKeys: ApiKeyRecord[] = []) {
  const byId = new Map(endpoints.map((ep) => [ep.id, ep]))
  const runtime = {
    onEvent: vi.fn(() => vi.fn()),
    endpointById: vi.fn((id: string) => byId.get(id)),
    endpointSummaries: vi.fn(() =>
      endpoints.map((ep) => ({
        id: ep.id,
        name: ep.name,
        enabled: ep.enabled,
        serverCount: 1,
        toolCount: 1,
        auth: ep.auth
      }))
    ),
    viewOf: vi.fn((id: string) => ({
      endpoint: byId.get(id),
      sources: [id],
      naming: 'flat'
    })),
    verifyApiKey: vi.fn((token: string) => verifyApiKeyToken(token, apiKeys)),
    logger: { log: vi.fn() },
    gateway: {
      listTools: vi.fn(() => []),
      callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }))
    },
    version: '0.2.2'
  }
  return runtime as unknown as CenterRuntime
}

describe('McpOAuthServer & HttpExits Auth', () => {
  const tempDirs: string[] = []
  let exits: HttpExits | undefined

  afterEach(() => {
    exits?.dispose()
    exits = undefined
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('completes RFC 9728 / 8414 / 7591 / PKCE OAuth 2.1 flow, refresh rotation, and revocation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-center-oauth-'))
    tempDirs.push(dir)
    const runtime = makeMockRuntime([
      { id: 'work', name: 'Work', enabled: true, auth: { mode: 'required', allowOAuth: true } }
    ])
    const oauth = new McpOAuthServer(runtime, { filePath: path.join(dir, 'oauth-server.json') })
    const origin = mkUrl('http', '127.0.0.1:8899')

    // 1. RFC 9728 Protected Resource Metadata
    const prmRes = new FakeResponse()
    const prmHandled = await oauth.handlePublicRequest(
      fakeRequest('GET', '/.well-known/oauth-protected-resource/mcp/work', {}),
      prmRes as unknown as http.ServerResponse,
      new URL(mkUrl('http', '127.0.0.1:8899', '/.well-known/oauth-protected-resource/mcp/work')),
      origin
    )
    expect(prmHandled).toBe(true)
    expect(prmRes.statusCode).toBe(200)
    expect(prmRes.json()).toMatchObject({
      resource: `${origin}/mcp/work`,
      authorization_servers: [origin]
    })

    // 2. RFC 8414 Authorization Server Metadata
    const asmRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest('GET', '/.well-known/oauth-authorization-server', {}),
      asmRes as unknown as http.ServerResponse,
      new URL(mkUrl('http', '127.0.0.1:8899', '/.well-known/oauth-authorization-server')),
      origin
    )
    expect(asmRes.statusCode).toBe(200)
    expect(asmRes.json()).toMatchObject({
      issuer: origin,
      code_challenge_methods_supported: ['S256']
    })

    // 3. RFC 7591 Dynamic Client Registration
    const redirectUri = mkUrl('http', '127.0.0.1:54321', '/callback')
    const regRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest(
        'POST',
        '/oauth/register',
        { 'content-type': 'application/json' },
        { client_name: 'Claude Desktop', redirect_uris: [redirectUri] }
      ),
      regRes as unknown as http.ServerResponse,
      new URL(mkUrl('http', '127.0.0.1:8899', '/oauth/register')),
      origin
    )
    expect(regRes.statusCode).toBe(201)
    const client = regRes.json<{ client_id: string }>()
    expect(client.client_id.startsWith('mcpc_')).toBe(true)

    // 4. GET /oauth/authorize (PKCE S256)
    const codeVerifier = crypto.randomBytes(32).toString('base64url')
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url')
    const authUrl = new URL(mkUrl('http', '127.0.0.1:8899', '/oauth/authorize'))
    authUrl.searchParams.set('response_type', 'code')
    authUrl.searchParams.set('client_id', client.client_id)
    authUrl.searchParams.set('redirect_uri', redirectUri)
    authUrl.searchParams.set('state', 'xyz-state')
    authUrl.searchParams.set('code_challenge', codeChallenge)
    authUrl.searchParams.set('code_challenge_method', 'S256')
    authUrl.searchParams.set('scope', 'read invoke')
    authUrl.searchParams.set('resource', `${origin}/mcp/work`)

    const consentRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest('GET', authUrl.pathname + authUrl.search, {}),
      consentRes as unknown as http.ServerResponse,
      authUrl,
      origin
    )
    expect(consentRes.statusCode).toBe(200)
    const html = consentRes.text()
    const requestId = /name="request_id" value="([^"]+)"/.exec(html)?.[1]
    const csrfToken = /name="csrf_token" value="([^"]+)"/.exec(html)?.[1]
    expect(requestId).toBeTruthy()
    expect(csrfToken).toBeTruthy()

    // 5. POST /oauth/authorize -> approve
    const approveBody = new URLSearchParams({
      request_id: requestId!,
      csrf_token: csrfToken!,
      decision: 'approve',
      endpoint: 'work'
    }).toString()
    const approveRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest('POST', '/oauth/authorize', { 'content-type': 'application/x-www-form-urlencoded' }, approveBody),
      approveRes as unknown as http.ServerResponse,
      new URL(mkUrl('http', '127.0.0.1:8899', '/oauth/authorize')),
      origin
    )
    expect(approveRes.statusCode).toBe(302)
    const callbackUrl = new URL(String(approveRes.getHeader('location')))
    expect(callbackUrl.searchParams.get('state')).toBe('xyz-state')
    const code = callbackUrl.searchParams.get('code')!
    expect(code.startsWith('mcc_')).toBe(true)

    // 6. POST /oauth/token with valid PKCE verifier
    const tokenBody = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: client.client_id,
      code_verifier: codeVerifier
    }).toString()
    const tokenRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest('POST', '/oauth/token', { 'content-type': 'application/x-www-form-urlencoded' }, tokenBody),
      tokenRes as unknown as http.ServerResponse,
      new URL(mkUrl('http', '127.0.0.1:8899', '/oauth/token')),
      origin
    )
    expect(tokenRes.statusCode).toBe(200)
    const tokens = tokenRes.json<{ access_token: string; refresh_token: string }>()
    expect(tokens.access_token.startsWith('mco_')).toBe(true)
    expect(tokens.refresh_token.startsWith('mcr_')).toBe(true)

    const principal = oauth.verifyAccessToken(tokens.access_token)
    expect(principal).toMatchObject({
      kind: 'oauth',
      name: 'Claude Desktop',
      scopes: ['read', 'invoke'],
      endpoints: ['work']
    })

    // 7. Refresh token rotation
    const refreshRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest(
        'POST',
        '/oauth/token',
        { 'content-type': 'application/x-www-form-urlencoded' },
        new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }).toString()
      ),
      refreshRes as unknown as http.ServerResponse,
      new URL(mkUrl('http', '127.0.0.1:8899', '/oauth/token')),
      origin
    )
    expect(refreshRes.statusCode).toBe(200)
    const rotated = refreshRes.json<{ access_token: string; refresh_token: string }>()
    expect(rotated.access_token).not.toBe(tokens.access_token)
    expect(oauth.verifyAccessToken(tokens.access_token)).toBeNull()
    expect(oauth.verifyAccessToken(rotated.access_token)?.kind).toBe('oauth')

    // 8. Revoke via RFC 7009
    const revokeRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest(
        'POST',
        '/oauth/revoke',
        { 'content-type': 'application/x-www-form-urlencoded' },
        new URLSearchParams({ token: rotated.access_token }).toString()
      ),
      revokeRes as unknown as http.ServerResponse,
      new URL(mkUrl('http', '127.0.0.1:8899', '/oauth/revoke')),
      origin
    )
    expect(revokeRes.statusCode).toBe(200)
    expect(oauth.verifyAccessToken(rotated.access_token)).toBeNull()
    expect(oauth.listGrants()).toHaveLength(0)
  })

  it('enforces endpoint auth modes (required, local-open, none) on /mcp/<id>', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-center-exit-auth-'))
    tempDirs.push(dir)
    const workKey = createApiKeyRecord({ name: 'Work Key', scopes: ['read', 'invoke'], endpoints: ['strict'] }, [])
    const otherKey = createApiKeyRecord(
      { name: 'Other Key', scopes: ['read', 'invoke'], endpoints: ['open'] },
      workKey.apiKeys
    )

    const runtime = makeMockRuntime(
      [
        { id: 'strict', name: 'Strict', enabled: true, auth: { mode: 'required', allowOAuth: true } },
        { id: 'local', name: 'Local', enabled: true, auth: { mode: 'local-open', allowOAuth: true } },
        { id: 'open', name: 'Open', enabled: true, auth: { mode: 'none', allowOAuth: false } }
      ],
      otherKey.apiKeys
    )
    const oauth = new McpOAuthServer(runtime, { filePath: path.join(dir, 'oauth-server.json') })
    exits = new HttpExits(runtime, oauth)
    const origin = mkUrl('http', '127.0.0.1:8899')

    const initBody = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } }
    }
    const baseHeaders = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream'
    }

    // strict: unauthenticated loopback -> 401 with WWW-Authenticate resource_metadata
    const strictUnauth = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/strict', baseHeaders, initBody, '127.0.0.1'),
      strictUnauth as unknown as http.ServerResponse,
      'strict',
      origin
    )
    expect(strictUnauth.statusCode).toBe(401)
    expect(String(strictUnauth.getHeader('www-authenticate'))).toContain('resource_metadata=')

    // strict: wrong endpoint key -> 403
    const strictWrong = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/strict', { ...baseHeaders, 'x-api-key': otherKey.token }, initBody, '127.0.0.1'),
      strictWrong as unknown as http.ServerResponse,
      'strict'
    )
    expect(strictWrong.statusCode).toBe(403)

    // strict: valid key -> 200
    const strictOk = new FakeResponse()
    await exits.handle(
      fakeRequest(
        'POST',
        '/mcp/strict',
        { ...baseHeaders, authorization: `Bearer ${workKey.token}` },
        initBody,
        '127.0.0.1'
      ),
      strictOk as unknown as http.ServerResponse,
      'strict'
    )
    expect(strictOk.statusCode).toBe(200)

    // local-open: loopback direct -> 200
    const localDirect = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/local', baseHeaders, initBody, '127.0.0.1'),
      localDirect as unknown as http.ServerResponse,
      'local'
    )
    expect(localDirect.statusCode).toBe(200)

    // local-open: remote IP without token -> 401
    const localRemote = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/local', baseHeaders, initBody, '203.0.113.10'),
      localRemote as unknown as http.ServerResponse,
      'local'
    )
    expect(localRemote.statusCode).toBe(401)

    // local-open: proxied (x-forwarded-for) without token -> 401
    const localProxied = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/local', { ...baseHeaders, 'x-forwarded-for': '203.0.113.10' }, initBody, '127.0.0.1'),
      localProxied as unknown as http.ServerResponse,
      'local'
    )
    expect(localProxied.statusCode).toBe(401)

    // open (mode: none): remote IP without token -> 200
    const openRemote = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/open', baseHeaders, initBody, '203.0.113.10'),
      openRemote as unknown as http.ServerResponse,
      'open'
    )
    expect(openRemote.statusCode).toBe(200)
  })
})
