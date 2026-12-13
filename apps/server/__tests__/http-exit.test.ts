import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type http from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import { HttpExits } from '../src/transports/http-exit.js'

function mockRuntime(endpoints: string[]) {
  const unsubscribe = vi.fn()
  const runtime = {
    onEvent: vi.fn(() => unsubscribe),
    endpointById: vi.fn((id: string) => (endpoints.includes(id) ? { id, enabled: true } : undefined)),
    viewOf: vi.fn((id: string) => ({
      endpoint: { id, enabled: true },
      sources: [id],
      naming: 'flat'
    })),
    gateway: {
      listTools: vi.fn(() => []),
      callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] }))
    },
    version: '0.1.0'
  }
  return { runtime: runtime as unknown as CenterRuntime, unsubscribe }
}

function fakeRequest(method: string, headers: Record<string, string>, body?: unknown): http.IncomingMessage {
  const text = body === undefined ? '' : JSON.stringify(body)
  const buf = Buffer.from(text, 'utf8')
  const stream = new PassThrough()
  stream.end(buf)
  const req = stream as unknown as http.IncomingMessage
  req.method = method
  req.url = '/'
  req.httpVersion = '1.1'
  req.headers = {
    host: '127.0.0.1:8899',
    ...(buf.length ? { 'content-length': String(buf.length) } : {}),
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  }
  req.rawHeaders = Object.entries(req.headers).flatMap(([k, v]) => [k, String(v)])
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
}

describe('HttpExits', () => {
  let exits: HttpExits | undefined

  afterEach(() => {
    exits?.dispose()
    exits = undefined
  })

  it('拒绝跨出口复用 mcp-session-id，且 dispose 会取消事件订阅', async () => {
    const { runtime, unsubscribe } = mockRuntime(['files', 'git'])
    exits = new HttpExits(runtime)

    // 1. 在 /mcp/files 初始化会话
    const initReq = fakeRequest(
      'POST',
      { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test', version: '1.0.0' }
        }
      }
    )
    const initRes = new FakeResponse()
    await exits.handle(initReq, initRes as unknown as http.ServerResponse, 'files')

    expect(initRes.statusCode, initRes.text()).toBe(200)
    const sessionId = initRes.getHeader('mcp-session-id')
    expect(typeof sessionId).toBe('string')
    expect(exits.stats().sessions).toBe(1)

    // 2. 带着 /mcp/files 的 sessionId 请求 /mcp/git 必须返回 404
    const crossReq = fakeRequest(
      'POST',
      {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-session-id': String(sessionId)
      },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    )
    const crossRes = new FakeResponse()
    await exits.handle(crossReq, crossRes as unknown as http.ServerResponse, 'git')
    expect(crossRes.statusCode).toBe(404)

    // 3. dispose 应退订事件并清空会话
    exits.dispose()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(exits.stats().sessions).toBe(0)
  })

  it('缺少 mcp-session-id 的 GET 请求在构造会话前直接返回 400，非法 POST 不会泄漏会话', async () => {
    const { runtime } = mockRuntime(['files'])
    exits = new HttpExits(runtime)

    const getReq = fakeRequest('GET', { accept: 'text/event-stream' })
    const getRes = new FakeResponse()
    await exits.handle(getReq, getRes as unknown as http.ServerResponse, 'files')
    expect(getRes.statusCode).toBe(400)
    expect(exits.stats().sessions).toBe(0)

    // 发送非 initialize 的 POST（不会建立会话），应自动关闭未初始化的 transport/server
    const badPost = fakeRequest(
      'POST',
      { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    )
    const badRes = new FakeResponse()
    await exits.handle(badPost, badRes as unknown as http.ServerResponse, 'files')
    expect(badRes.statusCode).toBe(400)
    expect(exits.stats().sessions).toBe(0)
  })
})
