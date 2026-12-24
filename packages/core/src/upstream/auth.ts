import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  UnauthorizedError,
  auth as runOAuthFlow,
  type OAuthClientProvider
} from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens
} from '@modelcontextprotocol/sdk/shared/auth.js'
import type { ServerEntry, UpstreamAuth } from '@iss-ai/mcp-center-shared'

/**
 * 展开 `${ENV_VAR}` 或 `${ENV_VAR:-default}` 占位符，避免在配置文件里明文硬编码密钥。
 */
export function expandEnvPlaceholders(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name: string, fallback?: string) => {
    const resolved = env[name]
    if (resolved !== undefined && resolved !== '') return resolved
    return fallback ?? ''
  })
}

/**
 * 解析上游 HTTP/SSE 请求 URL：支持 API Key 放在 query 参数的场景。
 */
export function resolveUpstreamUrl(entry: ServerEntry, env: NodeJS.ProcessEnv = process.env): URL {
  if (!entry.url) throw new Error(`MCP ${entry.id} 缺少 url`)
  const url = new URL(entry.url)
  if (entry.auth?.type === 'api-key' && entry.auth.in === 'query') {
    const paramName = entry.auth.queryParam?.trim() || 'api_key'
    const secret = expandEnvPlaceholders(entry.auth.value, env)
    if (secret) url.searchParams.set(paramName, secret)
  }
  return url
}

/**
 * 合成上游 HTTP/SSE 请求头：先展开自定义 `headers` 里的环境变量，再按 `entry.auth` 注入鉴权头。
 */
export function resolveUpstreamHeaders(
  entry: ServerEntry,
  env: NodeJS.ProcessEnv = process.env
): Record<string, string> | undefined {
  const result: Record<string, string> = {}
  if (entry.headers) {
    for (const [key, raw] of Object.entries(entry.headers)) {
      result[key] = expandEnvPlaceholders(raw, env)
    }
  }

  const auth = entry.auth
  if (auth && auth.type !== 'none' && auth.type !== 'oauth') {
    if (auth.type === 'bearer') {
      const token = expandEnvPlaceholders(auth.token, env).trim()
      if (token) result.Authorization = `Bearer ${token}`
    } else if (auth.type === 'api-key' && auth.in !== 'query') {
      const headerName = auth.header?.trim() || 'X-API-Key'
      const value = expandEnvPlaceholders(auth.value, env).trim()
      if (value) {
        const prefix = auth.prefix?.trim()
        result[headerName] = prefix ? `${prefix} ${value}` : value
      }
    } else if (auth.type === 'basic') {
      const username = expandEnvPlaceholders(auth.username, env)
      const password = expandEnvPlaceholders(auth.password, env)
      const encoded = Buffer.from(`${username}:${password}`, 'utf8').toString('base64')
      result.Authorization = `Basic ${encoded}`
    }
  }

  return Object.keys(result).length > 0 ? result : undefined
}

export interface StoredOAuthServerRecord {
  clientInformation?: OAuthClientInformationMixed
  tokens?: OAuthTokens
  codeVerifier?: string
  state?: string
  lastAuthUrl?: string
  updatedAt: string
}

/**
 * 上游 MCP OAuth 2.1 令牌与动态客户端注册（DCR）持久化存储。
 * 默认写入 `~/.mcp-center/secrets/oauth-tokens.json`，权限严格限制为 `0600`。
 */
export class OAuthTokenStore {
  readonly filePath: string
  private cache: Record<string, StoredOAuthServerRecord> | null = null

  constructor(filePath?: string) {
    this.filePath = filePath ?? path.join(os.homedir(), '.mcp-center', 'secrets', 'oauth-tokens.json')
  }

  private load(): Record<string, StoredOAuthServerRecord> {
    if (this.cache) return this.cache
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8')
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.cache = parsed as Record<string, StoredOAuthServerRecord>
          return this.cache
        }
      }
    } catch {
      // 文件损坏时退回空对象
    }
    this.cache = {}
    return this.cache
  }

  private save(data: Record<string, StoredOAuthServerRecord>): void {
    this.cache = data
    const dir = path.dirname(this.filePath)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = `${this.filePath}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.filePath)
    try {
      fs.chmodSync(this.filePath, 0o600)
    } catch {
      // ignore on platforms without POSIX chmod
    }
  }

  get(serverId: string): StoredOAuthServerRecord | undefined {
    return this.load()[serverId]
  }

  patch(serverId: string, update: Partial<StoredOAuthServerRecord>): StoredOAuthServerRecord {
    const data = this.load()
    const next: StoredOAuthServerRecord = {
      ...data[serverId],
      ...update,
      updatedAt: new Date().toISOString()
    }
    data[serverId] = next
    this.save(data)
    return next
  }

  delete(serverId: string): void {
    const data = this.load()
    if (!(serverId in data)) return
    delete data[serverId]
    this.save(data)
  }

  invalidate(serverId: string, scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    const data = this.load()
    const current = data[serverId]
    if (!current) return
    if (scope === 'all') {
      delete data[serverId]
      this.save(data)
      return
    }
    const next: StoredOAuthServerRecord = { ...current, updatedAt: new Date().toISOString() }
    if (scope === 'client') delete next.clientInformation
    if (scope === 'tokens') delete next.tokens
    if (scope === 'verifier') {
      delete next.codeVerifier
      delete next.state
    }
    data[serverId] = next
    this.save(data)
  }

  findServerByState(state: string): string | undefined {
    if (!state) return undefined
    const data = this.load()
    for (const [serverId, record] of Object.entries(data)) {
      if (record.state === state) return serverId
    }
    return undefined
  }
}

export interface FileOAuthClientProviderOptions {
  serverId: string
  serverName: string
  auth: Extract<UpstreamAuth, { type: 'oauth' }>
  redirectUrl: string
  store: OAuthTokenStore
  onAuthorizationUrl?: (url: string) => void
}

/**
 * 基于本地 `0600` 文件存储的 MCP SDK `OAuthClientProvider` 实现。
 * 支持预注册 clientId/clientSecret 以及 RFC 7591 动态客户端注册（DCR）与 PKCE。
 */
export class FileOAuthClientProvider implements OAuthClientProvider {
  lastAuthUrl?: string

  constructor(private readonly options: FileOAuthClientProviderOptions) {}

  get redirectUrl(): string {
    return this.options.redirectUrl
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: `MCP Center (${this.options.serverName})`,
      redirect_uris: [this.options.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: this.options.auth.clientSecret ? 'client_secret_post' : 'none',
      ...(this.options.auth.scopes?.length ? { scope: this.options.auth.scopes.join(' ') } : {})
    }
  }

  state(): string {
    const existing = this.options.store.get(this.options.serverId)?.state
    if (existing) return existing
    const generated = `${this.options.serverId}.${crypto.randomBytes(16).toString('base64url')}`
    this.options.store.patch(this.options.serverId, { state: generated })
    return generated
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    const stored = this.options.store.get(this.options.serverId)?.clientInformation
    if (stored) return stored
    if (this.options.auth.clientId) {
      const clientSecret = this.options.auth.clientSecret
        ? expandEnvPlaceholders(this.options.auth.clientSecret)
        : undefined
      return {
        client_id: expandEnvPlaceholders(this.options.auth.clientId),
        ...(clientSecret ? { client_secret: clientSecret } : {})
      }
    }
    return undefined
  }

  saveClientInformation(clientInformation: OAuthClientInformationMixed): void {
    this.options.store.patch(this.options.serverId, { clientInformation })
  }

  tokens(): OAuthTokens | undefined {
    return this.options.store.get(this.options.serverId)?.tokens
  }

  saveTokens(tokens: OAuthTokens): void {
    this.options.store.patch(this.options.serverId, {
      tokens,
      lastAuthUrl: undefined,
      state: undefined
    })
  }

  redirectToAuthorization(authorizationUrl: URL): void {
    const url = authorizationUrl.toString()
    this.lastAuthUrl = url
    this.options.store.patch(this.options.serverId, { lastAuthUrl: url })
    this.options.onAuthorizationUrl?.(url)
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.options.store.patch(this.options.serverId, { codeVerifier })
  }

  codeVerifier(): string {
    const verifier = this.options.store.get(this.options.serverId)?.codeVerifier
    if (!verifier) {
      throw new Error(`MCP ${this.options.serverId} 缺少 OAuth PKCE code_verifier，请重新发起授权`)
    }
    return verifier
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    this.options.store.invalidate(this.options.serverId, scope)
  }
}

export function isUnauthorizedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if (error instanceof UnauthorizedError) return true
  const err = error as { name?: string; cause?: unknown }
  if (err.name === 'UnauthorizedError') return true
  if (err.cause && err.cause !== error) return isUnauthorizedError(err.cause)
  return false
}

/** 主动发起或刷新上游 MCP 的 OAuth 2.1 授权，返回需要用户在浏览器打开的授权地址。 */
export async function startUpstreamOAuth(
  entry: ServerEntry,
  redirectUrl: string,
  store: OAuthTokenStore
): Promise<{ status: 'AUTHORIZED' | 'REDIRECT'; authUrl?: string }> {
  if (!entry.url) throw new Error(`MCP ${entry.id} 缺少 url`)
  const oauthConfig = entry.auth?.type === 'oauth' ? entry.auth : { type: 'oauth' as const }
  const provider = new FileOAuthClientProvider({
    serverId: entry.id,
    serverName: entry.name,
    auth: oauthConfig,
    redirectUrl,
    store
  })
  const result = await runOAuthFlow(provider, {
    serverUrl: entry.url,
    scope: oauthConfig.scopes?.join(' ')
  })
  return {
    status: result,
    authUrl: provider.lastAuthUrl ?? store.get(entry.id)?.lastAuthUrl
  }
}

/** 处理浏览器回调中的 `code`，完成 PKCE 令牌交换并落盘。 */
export async function finishUpstreamOAuth(
  entry: ServerEntry,
  code: string,
  redirectUrl: string,
  store: OAuthTokenStore
): Promise<void> {
  if (!entry.url) throw new Error(`MCP ${entry.id} 缺少 url`)
  const oauthConfig = entry.auth?.type === 'oauth' ? entry.auth : { type: 'oauth' as const }
  const provider = new FileOAuthClientProvider({
    serverId: entry.id,
    serverName: entry.name,
    auth: oauthConfig,
    redirectUrl,
    store
  })
  const result = await runOAuthFlow(provider, {
    serverUrl: entry.url,
    authorizationCode: code,
    scope: oauthConfig.scopes?.join(' ')
  })
  if (result !== 'AUTHORIZED') {
    throw new Error('OAuth 令牌交换未完成，请重试授权')
  }
}
