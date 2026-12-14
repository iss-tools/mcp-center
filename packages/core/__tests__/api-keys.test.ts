import { describe, expect, it } from 'vitest'
import { createApiKeyRecord, removeApiKeyRecord, updateApiKeyRecord, verifyApiKeyToken } from '../src/api-keys/index.js'

describe('API Key 核心管理与校验', () => {
  it('创建后返回明文 token 与哈希记录，且可被 verifyApiKeyToken 校验通过', () => {
    const { key, token, apiKeys } = createApiKeyRecord({ name: 'CI', scopes: ['invoke'], endpoints: ['files'] }, [])
    expect(token.startsWith('mc_')).toBe(true)
    expect(key.prefix).toBe(token.slice(0, 11))
    expect(apiKeys).toHaveLength(1)

    const verified = verifyApiKeyToken(token, apiKeys)
    expect(verified?.id).toBe(key.id)
    expect(verifyApiKeyToken('wrong-token', apiKeys)).toBeNull()
  })

  it('停用或删除后校验立即失效', () => {
    const created = createApiKeyRecord({ name: 'Bot', scopes: ['admin'] }, [])
    const disabled = updateApiKeyRecord(created.key.id, { enabled: false }, created.apiKeys)
    expect(verifyApiKeyToken(created.token, disabled.apiKeys)).toBeNull()

    const removed = removeApiKeyRecord(created.key.id, disabled.apiKeys)
    expect(removed.apiKeys).toHaveLength(0)
  })
})
