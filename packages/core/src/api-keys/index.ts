import crypto from 'node:crypto'
import {
  normalizeApiKeyEndpoints,
  normalizeApiKeyScopes,
  toPublicApiKey,
  type ApiKeyPublic,
  type ApiKeyRecord,
  type ApiKeyScope
} from '@iss-ai/mcp-center-shared'

export interface CreateApiKeyInput {
  name?: unknown
  scopes?: unknown
  endpoints?: unknown
}

export interface UpdateApiKeyInput {
  name?: unknown
  scopes?: unknown
  endpoints?: unknown
  enabled?: unknown
}

export function generateApiKeyToken(): string {
  return `mc_${crypto.randomBytes(24).toString('base64url')}`
}

export function hashApiKeyToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
  } catch {
    return false
  }
}

export function verifyApiKeyToken(token: string, records: readonly ApiKeyRecord[]): ApiKeyRecord | null {
  const trimmed = token.trim()
  if (!trimmed) return null
  const digest = hashApiKeyToken(trimmed)
  for (const record of records) {
    if (!record.enabled) continue
    if (safeEqualHex(record.tokenHash, digest)) return record
  }
  return null
}

export function createApiKeyRecord(
  input: CreateApiKeyInput,
  existing: readonly ApiKeyRecord[]
): { record: ApiKeyRecord; key: ApiKeyPublic; token: string; apiKeys: ApiKeyRecord[] } {
  const name = typeof input?.name === 'string' ? input.name.trim() : ''
  if (!name) throw new Error('API Key 名称必填')
  if (name.length > 64) throw new Error('API Key 名称不能超过 64 个字符')

  const scopes: ApiKeyScope[] = normalizeApiKeyScopes(input.scopes, ['invoke', 'read'])
  const endpoints = normalizeApiKeyEndpoints(input.endpoints)
  const token = generateApiKeyToken()
  const record: ApiKeyRecord = {
    id: crypto.randomUUID(),
    name,
    prefix: token.slice(0, 11),
    tokenHash: hashApiKeyToken(token),
    scopes,
    ...(endpoints ? { endpoints } : {}),
    enabled: true,
    createdAt: new Date().toISOString()
  }
  return {
    record,
    key: toPublicApiKey(record),
    token,
    apiKeys: [...existing, record]
  }
}

export function updateApiKeyRecord(
  id: string,
  patch: UpdateApiKeyInput,
  existing: readonly ApiKeyRecord[]
): { record: ApiKeyRecord; key: ApiKeyPublic; apiKeys: ApiKeyRecord[] } {
  const index = existing.findIndex((item) => item.id === id)
  if (index === -1) throw new Error(`API Key ${id} 不存在`)
  const current = existing[index]

  let name = current.name
  if (Object.prototype.hasOwnProperty.call(patch, 'name')) {
    const nextName = typeof patch.name === 'string' ? patch.name.trim() : ''
    if (!nextName) throw new Error('API Key 名称不能为空')
    if (nextName.length > 64) throw new Error('API Key 名称不能超过 64 个字符')
    name = nextName
  }

  const scopes = Object.prototype.hasOwnProperty.call(patch, 'scopes')
    ? normalizeApiKeyScopes(patch.scopes, current.scopes)
    : current.scopes

  let endpoints = current.endpoints
  if (Object.prototype.hasOwnProperty.call(patch, 'endpoints')) {
    endpoints = patch.endpoints === null ? undefined : normalizeApiKeyEndpoints(patch.endpoints)
  }

  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled

  const next: ApiKeyRecord = {
    ...current,
    name,
    scopes,
    enabled
  }
  if (endpoints) next.endpoints = endpoints
  else delete next.endpoints

  const apiKeys = existing.map((item, idx) => (idx === index ? next : item))
  return { record: next, key: toPublicApiKey(next), apiKeys }
}

export function removeApiKeyRecord(
  id: string,
  existing: readonly ApiKeyRecord[]
): { key: ApiKeyPublic; apiKeys: ApiKeyRecord[] } {
  const target = existing.find((item) => item.id === id)
  if (!target) throw new Error(`API Key ${id} 不存在`)
  return {
    key: toPublicApiKey(target),
    apiKeys: existing.filter((item) => item.id !== id)
  }
}
