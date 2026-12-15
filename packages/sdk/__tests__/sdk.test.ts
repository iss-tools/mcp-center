import { describe, expect, it } from 'vitest'
import {
  createMcpCenter,
  createMcpCenterClient,
  createMemoryAuditStore,
  createMemoryCommandStore,
  createMemoryConfigStore,
  createOpenApiClient,
  defineMcpPackage,
  definePlugin,
  defineTool,
  McpCenterApiError
} from '../src/index.js'

describe('@iss-ai/mcp-center-sdk full-capability extension facade', () => {
  it('embeds MCP Center with custom MCP, custom plugin, and memory stores without touching disk', async () => {
    let pluginChecked = false

    const customMcp = defineMcpPackage({
      id: 'ext',
      name: 'Extension Tools',
      description: 'Host extension tools',
      tools: [
        defineTool({
          name: 'greet',
          description: 'Return a greeting',
          shape: {},
          operation: 'read',
          execute: async () => ({
            content: [{ type: 'text', text: 'hello mcp-center' }]
          })
        })
      ]
    })

    const customPlugin = definePlugin({
      name: 'ext-guard',
      version: '1.0.0',
      description: 'Extension guard plugin',
      intercept: async (ctx) => {
        pluginChecked = true
        if (ctx.tool === 'blocked_tool') {
          return { decision: 'deny', reason: 'blocked by ext-guard' }
        }
        return { decision: 'allow', reason: 'allowed by ext-guard' }
      }
    })

    const configStore = createMemoryConfigStore()
    const auditStore = createMemoryAuditStore()
    const commandStore = createMemoryCommandStore()

    const center = await createMcpCenter({
      workspace: process.cwd(),
      control: false,
      stdio: false,
      relay: false,
      writeRuntimeInfo: false,
      watchConfig: false,
      silent: true
    })
      .withoutBuiltinMcps()
      .withoutDefaultPlugins()
      .useMcp(customMcp)
      .usePlugin(customPlugin)
      .useConfigStore(configStore)
      .useAuditStore(auditStore)
      .useCommandStore(commandStore)
      .start()

    try {
      expect(center.servers.list().some((server) => server.id === 'ext')).toBe(true)
      expect(center.tools.names()).toContain('ext__greet')

      const callResult = await center.tools.call({
        server: 'ext',
        tool: 'greet',
        arguments: { name: 'mcp-center' }
      })
      expect(callResult.isError).not.toBe(true)
      expect(callResult.content[0]).toMatchObject({ type: 'text', text: 'hello mcp-center' })
      expect(pluginChecked).toBe(true)

      const denied = await center.policy.evaluate({
        serverId: 'ext',
        tool: 'blocked_tool',
        operation: 'execute'
      })
      expect(denied.decision).toBe('deny')

      const { key, token } = center.apiKeys.create({ name: 'sdk-test', scopes: ['tools:call'] })
      expect(token.length).toBeGreaterThan(10)
      expect(center.apiKeys.list().some((item) => item.id === key.id)).toBe(true)
      expect(center.apiKeys.verify(token)?.id).toBe(key.id)
      expect(configStore.snapshot()?.apiKeys.some((item) => item.id === key.id)).toBe(true)
    } finally {
      await center.close()
    }
  })

  it('supports remote HTTP client subpath with custom paths and structured errors', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      calls.push({ url, headers: (init?.headers as Record<string, string>) ?? {} })
      if (url.endsWith('/custom/servers')) {
        return new Response(JSON.stringify({ servers: [] }), { status: 200 })
      }
      if (url.endsWith('/api/v1/health')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ error: 'forbidden', code: 'FORBIDDEN' }), { status: 403 })
    }

    const remote = createMcpCenterClient({
      baseUrl: '/proxy',
      endpoints: { servers: '/custom/servers' },
      getHeaders: () => ({ 'x-host': 'demo' }),
      fetch: mockFetch
    })

    const list = await remote.servers.list()
    expect(list.servers).toEqual([])
    expect(calls[0]?.url).toBe('/proxy/custom/servers')
    expect(calls[0]?.headers['x-host']).toBe('demo')

    await expect(remote.getState()).rejects.toBeInstanceOf(McpCenterApiError)

    const v1 = createOpenApiClient({
      baseUrl: '/proxy',
      apiKey: 'sample-key',
      fetch: mockFetch
    })
    const health = await v1.health()
    expect(health.ok).toBe(true)
  })
})
