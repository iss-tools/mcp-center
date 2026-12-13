import { describe, expect, it } from 'vitest'
import { ApiRouter, type ApiContext } from '../src/console/router.js'

function context(method: string, pathname: string): ApiContext {
  return {
    req: { method },
    url: new URL(pathname, 'http://127.0.0.1')
  } as unknown as ApiContext
}

describe('ApiRouter', () => {
  it('字符串路径按方法与完整路径匹配', async () => {
    const router = new ApiRouter()
    let hits = 0
    router.add('GET', '/api/health', () => {
      hits += 1
    })

    expect(await router.dispatch(context('GET', '/api/health'))).toBe(true)
    expect(hits).toBe(1)
    expect(await router.dispatch(context('POST', '/api/health'))).toBe(false)
    expect(await router.dispatch(context('GET', '/api/health/extra'))).toBe(false)
  })

  it('正则路径把参数交给处理函数', async () => {
    const router = new ApiRouter()
    let captured = ''
    router.add('POST', /^\/api\/approvals\/([^/]+)$/, (_ctx, match) => {
      captured = decodeURIComponent(match?.[1] ?? '')
    })

    expect(await router.dispatch(context('POST', '/api/approvals/abc%201'))).toBe(true)
    expect(captured).toBe('abc 1')
  })

  it('未命中时返回 false，由上层统一 404', async () => {
    const router = new ApiRouter()
    router.add('GET', '/api/a', () => undefined)
    expect(await router.dispatch(context('GET', '/api/b'))).toBe(false)
  })
})
