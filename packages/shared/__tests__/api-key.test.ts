import { describe, expect, it } from 'vitest'
import {
  apiKeyAllowsEndpoint,
  apiKeyHasScope,
  normalizeApiKeyEndpoints,
  normalizeApiKeys,
  normalizeApiKeyScopes,
  toPublicApiKey,
  type ApiKeyRecord
} from '../src/api-key.js'

const VALID_HASH = 'a'.repeat(64)

function sampleRecord(patch: Partial<ApiKeyRecord> = {}): ApiKeyRecord {
  return {
    id: 'key-1',
    name: 'CI Runner',
    prefix: 'mc_12345678',
    tokenHash: VALID_HASH,
    scopes: ['invoke'],
    enabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...patch
  }
}

describe('API Key 归一化与权限判定', () => {
  it('过滤非法条目与重复 id，保留合法记录并去重 scopes/endpoints', () => {
    const records = normalizeApiKeys([
      {
        id: 'key-1',
        name: 'CI',
        prefix: 'mc_1111',
        tokenHash: VALID_HASH,
        scopes: ['invoke', 'invalid', 'invoke'],
        endpoints: ['Coding', 'coding', 'files']
      },
      { id: 'key-1', name: 'Duplicate', prefix: 'mc_2222', tokenHash: VALID_HASH },
      { id: 'bad-hash', name: 'Bad', prefix: 'mc_3333', tokenHash: 'not-sha256' },
      null
    ])
    expect(records).toHaveLength(1)
    expect(records[0].scopes).toEqual(['invoke'])
    expect(records[0].endpoints).toEqual(['coding', 'files'])
    expect(records[0].enabled).toBe(true)
  })

  it('scopes 为空或无效时回退到默认值；endpoints 包含 * 时视为不限制', () => {
    expect(normalizeApiKeyScopes(['unknown'])).toEqual(['invoke', 'read'])
    expect(normalizeApiKeyEndpoints(['*'])).toBeUndefined()
    expect(normalizeApiKeyEndpoints([])).toBeUndefined()
  })

  it('admin 权限自动覆盖 invoke 与 read', () => {
    const admin = sampleRecord({ scopes: ['admin'] })
    expect(apiKeyHasScope(admin, 'admin')).toBe(true)
    expect(apiKeyHasScope(admin, 'invoke')).toBe(true)
    expect(apiKeyHasScope(admin, 'read')).toBe(true)

    const invoker = sampleRecord({ scopes: ['invoke'] })
    expect(apiKeyHasScope(invoker, 'invoke')).toBe(true)
    expect(apiKeyHasScope(invoker, 'read')).toBe(false)
    expect(apiKeyHasScope(invoker, 'admin')).toBe(false)
  })

  it('出口白名单控制：未配置放行全部，配置后仅放行指定出口', () => {
    expect(apiKeyAllowsEndpoint(sampleRecord(), 'all')).toBe(true)
    const scoped = sampleRecord({ endpoints: ['files', 'coding'] })
    expect(apiKeyAllowsEndpoint(scoped, 'files')).toBe(true)
    expect(apiKeyAllowsEndpoint(scoped, 'shell')).toBe(false)
  })

  it('公开视图剔除 tokenHash', () => {
    const pub = toPublicApiKey(sampleRecord())
    expect('tokenHash' in pub).toBe(false)
    expect(pub.prefix).toBe('mc_12345678')
  })
})
