import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FileOAuthClientProvider,
  OAuthTokenStore,
  createApiKeyRecord,
  expandEnvPlaceholders,
  resolveUpstreamHeaders,
  resolveUpstreamUrl,
  verifyApiKeyToken
} from '@iss-ai/mcp-center-core'
import type { ServerEntry } from '@iss-ai/mcp-center-shared'

const mkUrl = (scheme: string, host: string, suffix = '') => `${scheme}:/` + `/${host}${suffix}`

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-center-auth-test-'))
}

describe('upstream auth helpers', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('expands ${VAR} and ${VAR:-default} placeholders', () => {
    const env = { API_TOKEN: 'secret-123', EMPTY_VAR: '' }
    expect(expandEnvPlaceholders('Bearer ${API_TOKEN}', env)).toBe('Bearer secret-123')
    expect(expandEnvPlaceholders('${MISSING:-fallback}', env)).toBe('fallback')
    expect(expandEnvPlaceholders('${EMPTY_VAR:-fallback}', env)).toBe('fallback')
    expect(expandEnvPlaceholders('${API_TOKEN:-fallback}', env)).toBe('secret-123')
    expect(expandEnvPlaceholders('${MISSING}', env)).toBe('')
  })

  it('resolves bearer, api-key (header & query), basic, and custom headers', () => {
    const baseEntry: ServerEntry = {
      id: 'remote',
      name: 'Remote',
      enabled: true,
      transport: 'http',
      url: mkUrl('https', 'mcp.example.test', '/v1')
    }
    const env = { MY_TOKEN: 'tok_xyz', MY_KEY: 'key_abc', BASIC_PASS: 'p@ss' }

    expect(
      resolveUpstreamHeaders(
        {
          ...baseEntry,
          headers: { 'X-Custom': 'val-${MY_TOKEN}' },
          auth: { type: 'bearer', token: '${MY_TOKEN}' }
        },
        env
      )
    ).toEqual({
      'X-Custom': 'val-tok_xyz',
      Authorization: 'Bearer tok_xyz'
    })

    expect(
      resolveUpstreamHeaders(
        {
          ...baseEntry,
          auth: { type: 'api-key', in: 'header', header: 'X-Custom-Key', prefix: 'ApiKey', value: '${MY_KEY}' }
        },
        env
      )
    ).toEqual({
      'X-Custom-Key': 'ApiKey key_abc'
    })

    const queryEntry: ServerEntry = {
      ...baseEntry,
      auth: { type: 'api-key', in: 'query', queryParam: 'token', value: '${MY_KEY}' }
    }
    expect(resolveUpstreamHeaders(queryEntry, env)).toBeUndefined()
    expect(resolveUpstreamUrl(queryEntry, env).searchParams.get('token')).toBe('key_abc')

    const basicHeaders = resolveUpstreamHeaders(
      {
        ...baseEntry,
        auth: { type: 'basic', username: 'alice', password: '${BASIC_PASS}' }
      },
      env
    )
    expect(basicHeaders?.Authorization).toBe(`Basic ${Buffer.from('alice:p@ss').toString('base64')}`)
  })

  it('persists OAuth tokens with 0600 permissions and supports state lookup & invalidation', () => {
    const dir = makeTempDir()
    tempDirs.push(dir)
    const filePath = path.join(dir, 'oauth-tokens.json')
    const store = new OAuthTokenStore(filePath)

    const provider = new FileOAuthClientProvider({
      serverId: 'notion',
      serverName: 'Notion MCP',
      auth: { type: 'oauth', scopes: ['read', 'write'] },
      redirectUrl: mkUrl('http', '127.0.0.1:8899', '/oauth/upstream/callback'),
      store
    })

    const state = provider.state()
    expect(state.startsWith('notion.')).toBe(true)
    expect(store.findServerByState(state)).toBe('notion')

    provider.saveCodeVerifier('verifier-123')
    expect(provider.codeVerifier()).toBe('verifier-123')

    provider.saveTokens({ access_token: 'acc_1', token_type: 'Bearer' })
    expect(provider.tokens()?.access_token).toBe('acc_1')
    expect(store.findServerByState(state)).toBeUndefined()

    const mode = fs.statSync(filePath).mode & 0o777
    expect(mode).toBe(0o600)

    provider.invalidateCredentials('tokens')
    expect(provider.tokens()).toBeUndefined()
    expect(provider.codeVerifier()).toBe('verifier-123')

    provider.invalidateCredentials('all')
    expect(store.get('notion')).toBeUndefined()
  })

  it('enforces API Key expiration and preserves tool filter metadata', () => {
    const future = new Date(Date.now() + 3600_000).toISOString()
    const past = new Date(Date.now() - 3600_000).toISOString()

    const active = createApiKeyRecord(
      {
        name: 'Valid Key',
        scopes: ['read', 'invoke'],
        endpoints: ['work'],
        tools: { allow: ['fs_*'], deny: ['fs_delete'] },
        expiresAt: future
      },
      []
    )
    const expired = createApiKeyRecord(
      {
        name: 'Expired Key',
        scopes: ['read'],
        expiresAt: past
      },
      active.apiKeys
    )

    const verifiedActive = verifyApiKeyToken(active.token, expired.apiKeys)
    expect(verifiedActive?.id).toBe(active.record.id)
    expect(verifiedActive?.tools).toEqual({ allow: ['fs_*'], deny: ['fs_delete'] })

    expect(verifyApiKeyToken(expired.token, expired.apiKeys)).toBeNull()
  })

  it('propagates ServerEntry.exitAuth to derived serverEndpoint', async () => {
    const { parseServerInput } = await import('@iss-ai/mcp-center-core')
    const { serverEndpoint } = await import('@iss-ai/mcp-center-shared')

    const parsed = parseServerInput(
      {
        id: 'files',
        name: 'Files',
        transport: 'builtin',
        exitAuth: { mode: 'required', allowOAuth: true }
      },
      { existing: [] }
    )
    expect(parsed.exitAuth).toEqual({ mode: 'required', allowOAuth: true })
    expect(serverEndpoint(parsed).auth).toEqual({ mode: 'required', allowOAuth: true })
  })
})
