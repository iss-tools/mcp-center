import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import { RelayClient } from '../src/transports/relay-client.js'

interface FakeRelayHarness {
  port: number
  headers: http.IncomingHttpHeaders[]
  sockets: WebSocket[]
  waitForSocket: () => Promise<WebSocket>
  close: () => Promise<void>
}

async function createFakeRelay(): Promise<FakeRelayHarness> {
  const server = http.createServer()
  const wss = new WebSocketServer({ server })
  const headers: http.IncomingHttpHeaders[] = []
  const sockets: WebSocket[] = []
  const waiters: Array<(ws: WebSocket) => void> = []

  wss.on('connection', (ws, req) => {
    headers.push(req.headers)
    sockets.push(ws)
    const waiter = waiters.shift()
    if (waiter) waiter(ws)
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as AddressInfo).port

  return {
    port,
    headers,
    sockets,
    waitForSocket: () =>
      new Promise<WebSocket>((resolve) => {
        waiters.push(resolve)
      }),
    close: async () => {
      for (const s of wss.clients) s.terminate()
      wss.close()
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
    }
  }
}

function createMockRuntime(port: number, callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>) {
  const relayStatus = {
    state: 'disconnected' as string,
    relayUrl: `http://127.0.0.1:${port}`,
    channel: 'chan-test-123456',
    mcpUrl: `http://127.0.0.1:${port}/mcp?channel=chan-test-123456`,
    connectedAt: undefined as string | undefined,
    lastError: undefined as string | undefined,
    reconnects: 0
  }

  const runtime = {
    config: {
      workspace: '/tmp/ws',
      relayUrl: `http://127.0.0.1:${port}`,
      channel: 'chan-test-123456',
      relayTimeoutMs: 30_000,
      defaultExitAuth: { mode: 'local-open', allowOAuth: true }
    },
    relayWsUrl: `ws://127.0.0.1:${port}/ws?channel=chan-test-123456`,
    mcpUrl: `http://127.0.0.1:${port}/mcp?channel=chan-test-123456`,
    relayStatus,
    setRelayStatus: vi.fn((patch: Partial<typeof relayStatus>) => {
      Object.assign(relayStatus, patch)
    }),
    verifyApiKey: vi.fn((token: string) =>
      token === 'mc_test_key' ? { id: 'k1', name: 'Test Key', scopes: ['read', 'invoke'] } : null
    ),
    clearSessionTrustedRoots: vi.fn(),
    onEvent: vi.fn(() => () => undefined),
    viewOf: vi.fn(() => undefined),
    gateway: {
      listTools: vi.fn(() => []),
      callTool: vi.fn((name: string, args: Record<string, unknown>) => callTool(name, args))
    }
  }

  return { runtime: runtime as unknown as CenterRuntime, relayStatus }
}

describe('RelayClient', () => {
  let relay: FakeRelayHarness | undefined
  let client: RelayClient | undefined

  afterEach(async () => {
    client?.disconnect()
    client = undefined
    await relay?.close()
    relay = undefined
  })

  it('并发相同 JSON-RPC id 的请求按 rid 精确路由并还原原始 id，同时携带鉴权头', async () => {
    relay = await createFakeRelay()
    const resolvers = new Map<string, (value: unknown) => void>()

    const { runtime } = createMockRuntime(
      relay.port,
      (_name, args) =>
        new Promise((resolve) => {
          resolvers.set(String(args.tag), resolve)
        })
    )

    client = new RelayClient(runtime, { getDaemonSecret: () => 'local-daemon-secret-xyz' })
    const wsReady = relay.waitForSocket()
    client.connect()
    const serverWs = await wsReady

    // 验证握手头包含 x-center-channel 与 x-center-daemon-secret
    expect(relay.headers[0]?.['x-center-channel']).toBe('chan-test-123456')
    expect(relay.headers[0]?.['x-center-daemon-secret']).toBe('local-daemon-secret-xyz')

    const responses = new Map<string, { id: unknown; result?: { content: Array<{ text: string }> } }>()
    const gotTwo = new Promise<void>((resolve) => {
      serverWs.on('message', (raw) => {
        const frame = JSON.parse(String(raw)) as {
          type: string
          rid?: string
          payload?: { id: unknown; result?: { content: Array<{ text: string }> } }
        }
        if (frame.type === 'response' && frame.rid && frame.payload) {
          responses.set(frame.rid, frame.payload)
          if (responses.size === 2) resolve()
        }
      })
    })

    // 两个不同客户端同时发来 id 都为 1 的请求（携带有效 API Key）
    serverWs.send(
      JSON.stringify({
        type: 'request',
        rid: 'rid-first',
        headers: { authorization: 'Bearer mc_test_key' },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { tag: 'first' } } }
      })
    )
    serverWs.send(
      JSON.stringify({
        type: 'request',
        rid: 'rid-second',
        headers: { 'x-api-key': 'mc_test_key' },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { tag: 'second' } } }
      })
    )

    // 等两个调用都进入 gateway
    for (let i = 0; i < 50 && resolvers.size < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(resolvers.size).toBe(2)

    // 故意让第二个先完成、第一个后完成
    resolvers.get('second')!({ content: [{ type: 'text', text: 'reply-second' }] })
    resolvers.get('first')!({ content: [{ type: 'text', text: 'reply-first' }] })

    await gotTwo

    expect(responses.get('rid-first')?.id).toBe(1)
    expect(responses.get('rid-first')?.result?.content[0]?.text).toBe('reply-first')
    expect(responses.get('rid-second')?.id).toBe(1)
    expect(responses.get('rid-second')?.result?.content[0]?.text).toBe('reply-second')
  })

  it('断线重连后 reconnects 准确递增', async () => {
    relay = await createFakeRelay()
    const { runtime, relayStatus } = createMockRuntime(relay.port, async () => ({ content: [] }))
    client = new RelayClient(runtime)

    const firstConn = relay.waitForSocket()
    client.connect()
    await firstConn
    // 等 open 事件回调完成
    await new Promise((r) => setTimeout(r, 20))
    expect(relayStatus.reconnects).toBe(0)

    const secondConn = relay.waitForSocket()
    client.reconnect()
    await secondConn
    await new Promise((r) => setTimeout(r, 20))
    expect(relayStatus.reconnects).toBe(1)
  })
})
