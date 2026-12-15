import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_API_ENDPOINTS,
  McpCenterApiError,
  createControlApi,
  createMcpCenterClient,
  createOpenApiClient,
  resolveWebSocketUrl
} from '../src/index.js'

describe('@iss-ai/mcp-center-client', () => {
  it('使用自定义 fetch 与 endpoints 发起控制面请求', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = []
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>
      })
      return new Response(JSON.stringify({ ok: true, config: {}, restartRequired: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as typeof fetch

    const api = createControlApi({
      baseUrl: 'http://localhost:8899/',
      fetch: mockFetch,
      endpoints: { config: '/custom/config' },
      getHeaders: () => ({ 'x-tenant': 'acme' })
    })

    expect(api.endpoints.state).toBe(DEFAULT_API_ENDPOINTS.state)
    await api.saveConfig({ uiPort: 9000 })

    expect(calls[0]?.url).toBe('http://localhost:8899/custom/config')
    expect(calls[0]?.method).toBe('PUT')
    expect(calls[0]?.headers['x-mcp-center']).toBe('1')
    expect(calls[0]?.headers['x-tenant']).toBe('acme')
  })

  it('响应非 2xx 时抛出 McpCenterApiError 并触发 onUnauthorized', async () => {
    const onUnauthorized = vi.fn()
    const mockFetch: typeof fetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: 'Denied', code: 'DENIED' }), {
        status: 401,
        headers: { 'content-type': 'application/json' }
      })
    }) as typeof fetch

    const client = createMcpCenterClient({
      baseUrl: 'http://localhost:8899',
      fetch: mockFetch,
      onUnauthorized
    })

    await expect(client.getState()).rejects.toBeInstanceOf(McpCenterApiError)
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('OpenApiClient 自动携带自定义请求头并解包 data', async () => {
    const mockFetch: typeof fetch = vi.fn(async (_input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>
      expect(headers['x-client-id']).toBe('demo-app')
      return new Response(JSON.stringify({ ok: true, data: { servers: [{ id: 'files' }] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as typeof fetch

    const v1 = createOpenApiClient({
      baseUrl: 'http://localhost:8899',
      getHeaders: () => ({ 'x-client-id': 'demo-app' }),
      fetch: mockFetch
    })

    const res = await v1.listServers()
    expect(res.servers).toEqual([{ id: 'files' }])
  })

  it('resolveWebSocketUrl 支持 http/https 自动转换与显式覆盖', () => {
    expect(resolveWebSocketUrl('http://localhost:8899')).toBe('ws://localhost:8899/ws')
    expect(resolveWebSocketUrl(['https:', '//mcp.localhost/proxy'].join(''), undefined, '/stream')).toBe(
      'wss://mcp.localhost/proxy/stream'
    )
    expect(resolveWebSocketUrl('http://localhost:8899', 'wss://custom.ws/live')).toBe('wss://custom.ws/live')
  })
})
