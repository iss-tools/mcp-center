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
import type { ApiKeyRecord, Endpoint, EndpointAuthConfig } from '@iss-ai/mcp-center-shared'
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

function makeMockRuntime(endpoints: Endpoint[], apiKeys: ApiKeyRecord[] = [], defaultExitAuth?: EndpointAuthConfig) {
  const byId = new Map(endpoints.map((ep) => [ep.id, ep]))
  const runtime = {
    config: {
      defaultExitAuth
    },
    onEvent: vi.fn(() => vi.fn()),
    endpointById: vi.fn((id: string) => byId.get(id)),
    endpointSummaries: vi.fn(() =>
      endpoints.map((ep) => ({
        kind: 'group' as const,
        id: ep.id,
        name: ep.name,
        enabled: ep.enabled,
        sources: [ep.id],
        allSources: false,
        naming: 'flat' as const,
        transports: ['http' as const],
        toolCount: 1,
        path: `/mcp/${ep.id}`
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

function makeEndpoint(id: string, name: string): Endpoint {
  return {
    id,
    name,
    sources: [id],
    naming: 'flat',
    transports: ['http'],
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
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

  it('completes RFC 9728 / 8414 / 7591 / PKCE OAuth 2.1 flow, tool filter, refresh rotation, and revocation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-center-oauth-'))
    tempDirs.push(dir)
    const runtime = makeMockRuntime([makeEndpoint('work', 'Work'), makeEndpoint('other', 'Other')], [], {
      mode: 'required',
      allowOAuth: true
    })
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

    // 5. POST /oauth/authorize -> approve with tool filter
    const approveBody = new URLSearchParams({
      request_id: requestId!,
      csrf_token: csrfToken!,
      decision: 'approve',
      endpoint: 'work',
      tools_allow: 'files__*',
      tools_deny: 'files__delete'
    })
    approveBody.append('scope', 'read')
    approveBody.append('scope', 'invoke')
    const approveRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest(
        'POST',
        '/oauth/authorize',
        { 'content-type': 'application/x-www-form-urlencoded' },
        approveBody.toString()
      ),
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
      endpoints: ['work'],
      tools: { allow: ['files__*'], deny: ['files__delete'] }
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

  it('enforces global defaultExitAuth modes (required, local-open, none) on /mcp/<id>', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-center-exit-auth-'))
    tempDirs.push(dir)
    const workKey = createApiKeyRecord({ name: 'Work Key', scopes: ['read', 'invoke'], endpoints: ['work'] }, [])
    const otherKey = createApiKeyRecord(
      { name: 'Other Key', scopes: ['read', 'invoke'], endpoints: ['other'] },
      workKey.apiKeys
    )

    const runtime = makeMockRuntime([makeEndpoint('work', 'Work'), makeEndpoint('other', 'Other')], otherKey.apiKeys, {
      mode: 'required',
      allowOAuth: true
    })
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

    // required: unauthenticated loopback -> 401 with WWW-Authenticate resource_metadata
    const strictUnauth = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/work', baseHeaders, initBody, '127.0.0.1'),
      strictUnauth as unknown as http.ServerResponse,
      'work',
      origin
    )
    expect(strictUnauth.statusCode).toBe(401)
    expect(String(strictUnauth.getHeader('www-authenticate'))).toContain('resource_metadata=')

    // required: wrong endpoint key -> 403
    const strictWrong = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/work', { ...baseHeaders, 'x-api-key': otherKey.token }, initBody, '127.0.0.1'),
      strictWrong as unknown as http.ServerResponse,
      'work'
    )
    expect(strictWrong.statusCode).toBe(403)

    // required: valid key -> 200
    const strictOk = new FakeResponse()
    await exits.handle(
      fakeRequest(
        'POST',
        '/mcp/work',
        { ...baseHeaders, authorization: `Bearer ${workKey.token}` },
        initBody,
        '127.0.0.1'
      ),
      strictOk as unknown as http.ServerResponse,
      'work'
    )
    expect(strictOk.statusCode).toBe(200)

    // Switch global defaultExitAuth to local-open
    runtime.config.defaultExitAuth = { mode: 'local-open', allowOAuth: true }

    const localDirect = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/work', baseHeaders, initBody, '127.0.0.1'),
      localDirect as unknown as http.ServerResponse,
      'work'
    )
    expect(localDirect.statusCode).toBe(200)

    const localRemote = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/work', baseHeaders, initBody, '203.0.113.10'),
      localRemote as unknown as http.ServerResponse,
      'work'
    )
    expect(localRemote.statusCode).toBe(401)

    const localProxied = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/work', { ...baseHeaders, 'x-forwarded-for': '203.0.113.10' }, initBody, '127.0.0.1'),
      localProxied as unknown as http.ServerResponse,
      'work'
    )
    expect(localProxied.statusCode).toBe(401)

    // Switch global defaultExitAuth to none
    runtime.config.defaultExitAuth = { mode: 'none', allowOAuth: false }

    const openRemote = new FakeResponse()
    await exits.handle(
      fakeRequest('POST', '/mcp/work', baseHeaders, initBody, '203.0.113.10'),
      openRemote as unknown as http.ServerResponse,
      'work'
    )
    expect(openRemote.statusCode).toBe(200)
  })

  it('blocks direct POST approval from non-local /oauth/authorize and requires local console approval', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-center-oauth-remote-'))
    tempDirs.push(dir)
    const runtime = makeMockRuntime([makeEndpoint('work', 'Work')], [], {
      mode: 'required',
      allowOAuth: true
    })
    const oauth = new McpOAuthServer(runtime, { filePath: path.join(dir, 'oauth-server.json') })
    const origin = mkUrl('https', 'mcp.example.com')
    const redirectUri = mkUrl('https', 'client.example.com', '/callback')

    // Register client
    const regRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest(
        'POST',
        '/oauth/register',
        { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.5' },
        { client_name: 'Remote Agent', redirect_uris: [redirectUri] },
        '203.0.113.5'
      ),
      regRes as unknown as http.ServerResponse,
      new URL(`${origin}/oauth/register`),
      origin
    )
    expect(regRes.statusCode).toBe(201)
    const { client_id: clientId } = regRes.json<{ client_id: string }>()

    // 1. Remote GET /oauth/authorize -> read-only waiting page (no approval form)
    const codeVerifier = crypto.randomBytes(32).toString('base64url')
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url')
    const authUrl = new URL(`${origin}/oauth/authorize`)
    authUrl.searchParams.set('response_type', 'code')
    authUrl.searchParams.set('client_id', clientId)
    authUrl.searchParams.set('redirect_uri', redirectUri)
    authUrl.searchParams.set('state', 'remote-state')
    authUrl.searchParams.set('code_challenge', codeChallenge)
    authUrl.searchParams.set('code_challenge_method', 'S256')
    authUrl.searchParams.set('scope', 'read invoke')

    const waitRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest(
        'GET',
        authUrl.pathname + authUrl.search,
        { 'x-forwarded-for': '203.0.113.5' },
        undefined,
        '127.0.0.1'
      ),
      waitRes as unknown as http.ServerResponse,
      authUrl,
      origin
    )
    expect(waitRes.statusCode).toBe(200)
    const waitHtml = waitRes.text()
    expect(waitHtml).toContain('等待本机机主审批')
    expect(waitHtml).not.toContain('method="POST"')

    const statusMatch = /\/oauth\/authorize\/status\?id=([^&"]+)&token=([^"&]+)/.exec(waitHtml)
    expect(statusMatch).toBeTruthy()
    const pendingId = decodeURIComponent(statusMatch![1])
    const statusToken = decodeURIComponent(statusMatch![2])

    // 2. Remote POST /oauth/authorize -> hard rejected with 403 even with valid id + token
    const forgedPost = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest(
        'POST',
        '/oauth/authorize',
        { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': '203.0.113.5' },
        new URLSearchParams({ request_id: pendingId, csrf_token: statusToken, decision: 'approve' }).toString(),
        '127.0.0.1'
      ),
      forgedPost as unknown as http.ServerResponse,
      new URL(`${origin}/oauth/authorize`),
      origin
    )
    expect(forgedPost.statusCode).toBe(403)
    expect(oauth.listPending()).toHaveLength(1)

    // 3. Status endpoint rejects wrong token and reports pending for valid token
    const badStatusRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest('GET', `/oauth/authorize/status?id=${pendingId}&token=wrong`, {}),
      badStatusRes as unknown as http.ServerResponse,
      new URL(`${origin}/oauth/authorize/status?id=${pendingId}&token=wrong`),
      origin
    )
    expect(badStatusRes.statusCode).toBe(403)

    const pendingStatusRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest('GET', `/oauth/authorize/status?id=${pendingId}&token=${statusToken}`, {}),
      pendingStatusRes as unknown as http.ServerResponse,
      new URL(`${origin}/oauth/authorize/status?id=${pendingId}&token=${statusToken}`),
      origin
    )
    expect(pendingStatusRes.statusCode).toBe(200)
    expect(pendingStatusRes.json()).toEqual({ status: 'pending' })

    // 4. Local owner approves via console -> status returns resolved redirectUrl once
    const resolved = oauth.resolvePending(pendingId, 'approve', ['work'], { scopes: ['read'] })
    expect(resolved?.redirectUrl).toContain('code=mcc_')

    const resolvedStatusRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest('GET', `/oauth/authorize/status?id=${pendingId}&token=${statusToken}`, {}),
      resolvedStatusRes as unknown as http.ServerResponse,
      new URL(`${origin}/oauth/authorize/status?id=${pendingId}&token=${statusToken}`),
      origin
    )
    expect(resolvedStatusRes.statusCode).toBe(200)
    expect(resolvedStatusRes.json()).toEqual({ status: 'resolved', redirectUrl: resolved!.redirectUrl })

    // Consumed once -> subsequent poll sees expired
    const secondPollRes = new FakeResponse()
    await oauth.handlePublicRequest(
      fakeRequest('GET', `/oauth/authorize/status?id=${pendingId}&token=${statusToken}`, {}),
      secondPollRes as unknown as http.ServerResponse,
      new URL(`${origin}/oauth/authorize/status?id=${pendingId}&token=${statusToken}`),
      origin
    )
    expect(secondPollRes.statusCode).toBe(200)
    expect(secondPollRes.json()).toEqual({ status: 'expired' })
  })

  it('supports full channel-scoped OAuth 2.1 flow through handleRelayHttpRequest', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-center-oauth-relay-'))
    tempDirs.push(dir)
    const runtime = makeMockRuntime([makeEndpoint('search', 'Search')], [], {
      mode: 'local-open',
      allowOAuth: true
    })
    const oauth = new McpOAuthServer(runtime, { filePath: path.join(dir, 'oauth-server.json') })
    const publicOrigin = mkUrl('https', 'relay.example.test')
    const channel = 'chan_relay_123456'
    const pathPrefix = `/c/${channel}`
    const redirectUri = mkUrl('http', '127.0.0.1:43210', '/cb')

    // 1. RFC 9728 Protected Resource Metadata via relay
    const prm = await oauth.handleRelayHttpRequest({
      method: 'GET',
      path: '/.well-known/oauth-protected-resource/mcp?endpoint=search',
      publicOrigin,
      pathPrefix
    })
    expect(prm.status).toBe(200)
    expect(JSON.parse(prm.body)).toMatchObject({
      resource: `${publicOrigin}/mcp?channel=${channel}&endpoint=search`,
      authorization_servers: [`${publicOrigin}${pathPrefix}`]
    })

    // 2. RFC 8414 Authorization Server Metadata via relay
    const asm = await oauth.handleRelayHttpRequest({
      method: 'GET',
      path: '/.well-known/oauth-authorization-server',
      publicOrigin,
      pathPrefix
    })
    expect(asm.status).toBe(200)
    expect(JSON.parse(asm.body)).toMatchObject({
      issuer: `${publicOrigin}${pathPrefix}`,
      authorization_endpoint: `${publicOrigin}${pathPrefix}/oauth/authorize`,
      token_endpoint: `${publicOrigin}${pathPrefix}/oauth/token`,
      registration_endpoint: `${publicOrigin}${pathPrefix}/oauth/register`
    })

    // 3. RFC 7591 Dynamic Client Registration via relay
    const reg = await oauth.handleRelayHttpRequest({
      method: 'POST',
      path: '/oauth/register',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Cherry Studio', redirect_uris: [redirectUri] }),
      publicOrigin,
      pathPrefix
    })
    expect(reg.status).toBe(201)
    const { client_id: clientId } = JSON.parse(reg.body) as { client_id: string }

    // 4. GET /oauth/authorize via relay -> remote waiting page with channel-scoped status polling URL
    const codeVerifier = crypto.randomBytes(32).toString('base64url')
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url')
    const authParams = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      state: 'relay-state',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      scope: 'read invoke',
      resource: `${publicOrigin}/mcp?channel=${channel}&endpoint=search`
    })
    const waitPage = await oauth.handleRelayHttpRequest({
      method: 'GET',
      path: `/oauth/authorize?${authParams.toString()}`,
      publicOrigin,
      pathPrefix
    })
    expect(waitPage.status).toBe(200)
    expect(waitPage.body).toContain('等待本机机主审批')
    expect(waitPage.body).toContain(`${pathPrefix}/oauth/authorize/status?id=`)
    expect(oauth.listPending()[0]?.endpoints).toEqual(['search'])

    const statusMatch = /\/oauth\/authorize\/status\?id=([^&"]+)&token=([^"&]+)/.exec(waitPage.body)
    expect(statusMatch).toBeTruthy()
    const pendingId = decodeURIComponent(statusMatch![1])
    const statusToken = decodeURIComponent(statusMatch![2])

    // 5. Remote POST /oauth/authorize via relay -> 403
    const forgedPost = await oauth.handleRelayHttpRequest({
      method: 'POST',
      path: '/oauth/authorize',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ request_id: pendingId, csrf_token: statusToken, decision: 'approve' }).toString(),
      publicOrigin,
      pathPrefix
    })
    expect(forgedPost.status).toBe(403)

    // 6. Local owner approves in console -> waiting page poll gets redirectUrl with code
    const resolved = oauth.resolvePending(pendingId, 'approve', ['search'])
    expect(resolved?.redirectUrl).toContain('code=mcc_')

    const statusPoll = await oauth.handleRelayHttpRequest({
      method: 'GET',
      path: `/oauth/authorize/status?id=${encodeURIComponent(pendingId)}&token=${encodeURIComponent(statusToken)}`,
      publicOrigin,
      pathPrefix
    })
    expect(statusPoll.status).toBe(200)
    const { redirectUrl } = JSON.parse(statusPoll.body) as { redirectUrl: string }
    const code = new URL(redirectUrl).searchParams.get('code')!

    // 7. POST /oauth/token via relay -> access_token mco_...
    const tokenRes = await oauth.handleRelayHttpRequest({
      method: 'POST',
      path: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: codeVerifier
      }).toString(),
      publicOrigin,
      pathPrefix
    })
    expect(tokenRes.status).toBe(200)
    const { access_token: accessToken } = JSON.parse(tokenRes.body) as { access_token: string }
    expect(accessToken.startsWith('mco_')).toBe(true)
    expect(oauth.verifyAccessToken(accessToken)).toMatchObject({
      kind: 'oauth',
      name: 'Cherry Studio',
      endpoints: ['search']
    })
  })
})
