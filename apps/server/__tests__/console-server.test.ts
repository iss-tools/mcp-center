import http from 'node:http'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import { clampLimit, decodePathParam, HttpError, readBody } from '../src/console/body.js'
import {
  isAllowedHost,
  isAllowedOrigin,
  resolveUiHost,
  startControlServer,
  type ControlServer
} from '../src/console/server.js'
import type { ControlDeps } from '../src/console/router.js'
import type { RelayClient } from '../src/transports/relay-client.js'

function mockControlArgs() {
  const runtime = {
    version: '0.1.0',
    config: {
      uiPort: 0,
      ingress: { mode: 'local', publicOrigin: '' }
    },
    onEvent: vi.fn(() => () => undefined),
    snapshot: vi.fn(() => ({ ok: true })),
    logger: {
      recent: vi.fn((limit: number) => [{ limit }]),
      clear: vi.fn(),
      log: vi.fn()
    },
    commandHistory: {
      dates: vi.fn(() => []),
      list: vi.fn(({ limit }: { limit: number }) => [{ limit }])
    },
    approvals: {
      pendingList: vi.fn(() => []),
      historyList: vi.fn(() => []),
      resolve: vi.fn(() => null)
    },
    endpointById: vi.fn(() => undefined)
  } as unknown as CenterRuntime

  const relay = {
    connected: false,
    active: false,
    connect: vi.fn(),
    disconnect: vi.fn(),
    reconnect: vi.fn()
  } as unknown as RelayClient

  const deps = {
    ingress: {
      start: vi.fn(),
      stop: vi.fn(),
      clear: vi.fn(),
      get: vi.fn(() => ({ mode: 'local', state: 'off' }))
    },
    localRelay: {
      get: vi.fn(() => ({ running: false, managed: false, local: true })),
      start: vi.fn(),
      stop: vi.fn(),
      syncFromConfig: vi.fn()
    }
  } as unknown as ControlDeps

  return { runtime, relay, deps }
}

function rawHttpRequest(
  port: number,
  options: { method?: string; path: string; headers?: Record<string, string>; body?: string }
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method: options.method ?? 'GET',
        path: options.path,
        headers: options.headers
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
      }
    )
    req.on('error', reject)
    if (options.body) req.write(options.body)
    req.end()
  })
}

describe('console Host / Origin 校验（防 DNS Rebinding）', () => {
  it('resolveUiHost 默认 127.0.0.1，允许通过 MCP_CENTER_UI_HOST 覆盖', () => {
    expect(resolveUiHost({})).toBe('127.0.0.1')
    expect(resolveUiHost({ MCP_CENTER_UI_HOST: '  ' })).toBe('127.0.0.1')
    expect(resolveUiHost({ MCP_CENTER_UI_HOST: '0.0.0.0' })).toBe('0.0.0.0')
  })

  it('isAllowedHost 只允许本机端口、Vite 端口及 MCP_CENTER_ALLOWED_HOSTS', () => {
    const prev = process.env.MCP_CENTER_ALLOWED_HOSTS
    try {
      delete process.env.MCP_CENTER_ALLOWED_HOSTS
      expect(isAllowedHost('127.0.0.1:8899', 8899)).toBe(true)
      expect(isAllowedHost('localhost:8899', 8899)).toBe(true)
      expect(isAllowedHost('localhost:5173', 8899)).toBe(true)
      expect(isAllowedHost('127.0.0.1:5180', 8899)).toBe(true)

      expect(isAllowedHost('evil.example.com:8899', 8899)).toBe(false)
      expect(isAllowedHost('127.0.0.1:9999', 8899)).toBe(false)
      expect(isAllowedHost('localhost', 8899)).toBe(false)
      expect(isAllowedHost(undefined, 8899)).toBe(false)

      process.env.MCP_CENTER_ALLOWED_HOSTS = 'mcp-center:8899,console.internal.example'
      expect(isAllowedHost('mcp-center:8899', 8899)).toBe(true)
      expect(isAllowedHost('CONSOLE.INTERNAL.EXAMPLE', 8899)).toBe(true)
      expect(isAllowedHost('other.example:8899', 8899)).toBe(false)

      process.env.MCP_CENTER_ALLOWED_HOSTS = '*'
      expect(isAllowedHost('any.host:18899', 8899)).toBe(true)
    } finally {
      if (prev === undefined) delete process.env.MCP_CENTER_ALLOWED_HOSTS
      else process.env.MCP_CENTER_ALLOWED_HOSTS = prev
    }
  })

  it('isAllowedOrigin 限制到本机绑定端口、Vite 端口及 MCP_CENTER_ALLOWED_ORIGINS', () => {
    const prev = process.env.MCP_CENTER_ALLOWED_ORIGINS
    try {
      delete process.env.MCP_CENTER_ALLOWED_ORIGINS
      expect(isAllowedOrigin(undefined, 8899)).toBe(true)
      expect(isAllowedOrigin('http://127.0.0.1:8899', 8899)).toBe(true)
      expect(isAllowedOrigin('http://localhost:5173', 8899)).toBe(true)
      expect(isAllowedOrigin('http://127.0.0.1:9999', 8899)).toBe(false)
      expect(isAllowedOrigin('https://evil.example.com', 8899)).toBe(false)

      process.env.MCP_CENTER_ALLOWED_ORIGINS = 'https://console.internal.example'
      expect(isAllowedOrigin('https://console.internal.example', 8899)).toBe(true)
    } finally {
      if (prev === undefined) delete process.env.MCP_CENTER_ALLOWED_ORIGINS
      else process.env.MCP_CENTER_ALLOWED_ORIGINS = prev
    }
  })
})

describe('console body / path / limit 工具函数', () => {
  it('readBody 正确拼接跨 TCP 分片的多字节 UTF-8 字符，并按字节上限返回 413', async () => {
    const text = '你好世界🚀MCP中心'
    const full = Buffer.from(text, 'utf8')
    const stream = new PassThrough()
    // 故意在多字节字符中间切分
    stream.write(full.subarray(0, 2))
    stream.write(full.subarray(2, 7))
    stream.end(full.subarray(7))

    expect(await readBody(stream as unknown as http.IncomingMessage)).toBe(text)

    const big = new PassThrough()
    big.end(Buffer.alloc(1_000_001, 0x61))
    await expect(readBody(big as unknown as http.IncomingMessage)).rejects.toMatchObject({ status: 413 })
  })

  it('decodePathParam 将非法百分号编码转为 400 HttpError，clampLimit 钳制越界值', () => {
    expect(decodePathParam('abc%201')).toBe('abc 1')
    expect(() => decodePathParam('%E0%A4%A')).toThrow(HttpError)
    try {
      decodePathParam('%ZZ')
    } catch (err) {
      expect((err as HttpError).status).toBe(400)
    }

    expect(clampLimit(null)).toBe(200)
    expect(clampLimit('NaN')).toBe(200)
    expect(clampLimit('-5')).toBe(1)
    expect(clampLimit('999999')).toBe(2000)
    expect(clampLimit('42')).toBe(42)
  })
})

describe('startControlServer 集成校验', () => {
  let control: ControlServer | undefined

  afterEach(async () => {
    await control?.close()
    control = undefined
  })

  it('支持 uiPort=0 返回真实绑定端口，拦截伪造 Host / Origin，并校验隧道 hostname', async () => {
    const { runtime, relay, deps } = mockControlArgs()
    control = await startControlServer(runtime, relay, deps)
    expect(control.port).toBeGreaterThan(0)
    expect(control.url).toBe(`http://127.0.0.1:${control.port}`)

    // 伪造 Host 头被 403 拒绝（DNS rebinding 防护）
    const badHost = await rawHttpRequest(control.port, {
      path: '/api/health',
      headers: { host: `evil.example:${control.port}` }
    })
    expect(badHost.status).toBe(403)

    // 合法 Host + 非法 Origin 被 403 拒绝
    const badOrigin = await rawHttpRequest(control.port, {
      path: '/api/health',
      headers: { host: `127.0.0.1:${control.port}`, origin: 'http://127.0.0.1:9999' }
    })
    expect(badOrigin.status).toBe(403)

    // 合法请求返回 200
    const ok = await rawHttpRequest(control.port, {
      path: '/api/health',
      headers: { host: `127.0.0.1:${control.port}` }
    })
    expect(ok.status).toBe(200)

    // 隧道启动接口对非法 hostname 返回 400
    const badTunnel = await rawHttpRequest(control.port, {
      method: 'POST',
      path: '/api/ingress/tunnel/start',
      headers: {
        host: `127.0.0.1:${control.port}`,
        'content-type': 'application/json',
        'x-mcp-center': '1'
      },
      body: JSON.stringify({ hostname: '--evil\nservice: bad', kind: 'named' })
    })
    expect(badTunnel.status).toBe(400)
    expect(deps.ingress.start).not.toHaveBeenCalled()
  })
})
