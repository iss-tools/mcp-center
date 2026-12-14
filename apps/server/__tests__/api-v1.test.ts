import type http from 'node:http'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { createApiKeyRecord, verifyApiKeyToken, type CenterRuntime } from '@iss-ai/mcp-center-core'
import type { ApiKeyRecord, Endpoint } from '@iss-ai/mcp-center-shared'
import { dispatchApiV1 } from '../src/api-v1/index.js'

interface InvokeResult {
  status: number
  body: Record<string, unknown>
}

function makeFakeRuntime(keys: ApiKeyRecord[]): CenterRuntime {
  const endpoints: Endpoint[] = [
    {
      id: 'center',
      name: 'Center',
      sources: ['center'],
      naming: 'flat',
      transports: ['http'],
      enabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    },
    {
      id: 'files',
      name: 'Files',
      sources: ['files'],
      naming: 'flat',
      transports: ['http'],
      enabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
  ]

  return {
    version: '0.2.1',
    verifyApiKey: (token: string) => verifyApiKeyToken(token, keys),
    endpointSummaries: () =>
      endpoints.map((ep) => ({
        kind: 'mcp' as const,
        id: ep.id,
        name: ep.name,
        enabled: ep.enabled,
        sources: Array.isArray(ep.sources) ? ep.sources : [],
        allSources: false,
        naming: 'flat' as const,
        transports: ep.transports,
        toolCount: 1,
        path: `/mcp/${ep.id}`
      })),
    endpointById: (id: string) => endpoints.find((ep) => ep.id === id),
    endpointKind: () => 'mcp',
    viewFor: (ep: Endpoint) => ({ endpoint: ep, tools: [] }),
    gateway: {
      listTools: () => [
        {
          name: 'health_check',
          serverId: 'center',
          tool: 'health_check',
          description: 'Health check',
          inputSchema: { type: 'object', properties: {} }
        }
      ],
      callTool: async (name: string, args: Record<string, unknown>) => ({
        isError: false,
        content: [{ type: 'text', text: JSON.stringify({ ok: true, name, args }) }]
      })
    },
    registry: { list: () => [] },
    discovery: { states: () => [] },
    approvals: {
      pendingList: () => [],
      historyList: () => [],
      resolve: (id: string, allow: boolean) => (id === 'req-1' ? { id, status: allow ? 'allowed' : 'denied' } : null)
    },
    logger: { recent: () => [] },
    addEndpoint: (body: Record<string, unknown>) => ({ id: String(body.id), name: String(body.name ?? body.id) }),
    removeEndpoint: (id: string) => ({ id })
  } as unknown as CenterRuntime
}

async function invoke(
  runtime: CenterRuntime,
  method: string,
  pathname: string,
  options: { token?: string; body?: unknown } = {}
): Promise<InvokeResult> {
  const payload = options.body !== undefined ? JSON.stringify(options.body) : ''
  const req = Readable.from(payload ? [Buffer.from(payload)] : []) as unknown as http.IncomingMessage
  req.method = method
  req.url = pathname
  req.headers = {
    host: 'localhost:8899',
    ...(options.token ? { authorization: ['Bearer', options.token].join(' ') } : {}),
    ...(payload ? { 'content-type': 'application/json' } : {})
  }

  let status = 200
  let body: Record<string, unknown> = {}
  const res = {
    writableEnded: false,
    writeHead: () => res,
    write: () => true,
    end: () => {
      res.writableEnded = true
    }
  } as unknown as http.ServerResponse

  await dispatchApiV1({
    req,
    res,
    url: new URL(pathname, 'http://localhost:8899'),
    runtime,
    cors: {},
    send: (code, data) => {
      status = code
      body = data as Record<string, unknown>
    }
  })

  return { status, body }
}

describe('对外集成接口 /api/v1', () => {
  it('health 与 openapi.json 无需鉴权即可访问', async () => {
    const runtime = makeFakeRuntime([])
    const health = await invoke(runtime, 'GET', '/api/v1/health')
    expect(health.status).toBe(200)
    expect(health.body).toMatchObject({ ok: true, apiVersion: 'v1' })

    const spec = await invoke(runtime, 'GET', '/api/v1/openapi.json')
    expect(spec.status).toBe(200)
    expect(spec.body.openapi).toBe('3.1.0')
    expect(spec.body.paths).toHaveProperty('/api/v1/endpoints/{id}/tools/{tool}/call')
  })

  it('缺少或错误凭证返回 401 UNAUTHORIZED', async () => {
    const runtime = makeFakeRuntime([])
    const missing = await invoke(runtime, 'GET', '/api/v1/endpoints')
    expect(missing.status).toBe(401)
    expect(missing.body).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } })

    const wrong = await invoke(runtime, 'GET', '/api/v1/endpoints', { token: 'invalid-sample' })
    expect(wrong.status).toBe(401)
    expect(wrong.body).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } })
  })

  it('invoke 权限仅允许访问白名单出口并调用工具，禁止越权出口与管理接口', async () => {
    const created = createApiKeyRecord({ name: 'Runner', scopes: ['invoke'], endpoints: ['center'] }, [])
    const runtime = makeFakeRuntime(created.apiKeys)

    const endpoints = await invoke(runtime, 'GET', '/api/v1/endpoints', { token: created.token })
    expect(endpoints.status).toBe(200)
    expect((endpoints.body.endpoints as Array<{ id: string }>).map((item) => item.id)).toEqual(['center'])

    const deniedEp = await invoke(runtime, 'GET', '/api/v1/endpoints/files/tools', { token: created.token })
    expect(deniedEp.status).toBe(403)
    expect(deniedEp.body).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } })

    const deniedAdmin = await invoke(runtime, 'POST', '/api/v1/endpoints', {
      token: created.token,
      body: { id: 'ci' }
    })
    expect(deniedAdmin.status).toBe(403)

    const call = await invoke(runtime, 'POST', '/api/v1/endpoints/center/tools/health_check/call', {
      token: created.token,
      body: { arguments: { ping: 1 } }
    })
    expect(call.status).toBe(200)
    expect(call.body).toMatchObject({ ok: true, endpoint: 'center', tool: 'health_check' })
  })

  it('admin 权限可创建分组与处理审批', async () => {
    const created = createApiKeyRecord({ name: 'Admin', scopes: ['admin'] }, [])
    const runtime = makeFakeRuntime(created.apiKeys)

    const ep = await invoke(runtime, 'POST', '/api/v1/endpoints', {
      token: created.token,
      body: { id: 'ci-group', name: 'CI' }
    })
    expect(ep.status).toBe(201)

    const resolved = await invoke(runtime, 'POST', '/api/v1/approvals/req-1/resolve', {
      token: created.token,
      body: { decision: 'allow' }
    })
    expect(resolved.status).toBe(200)
    expect(resolved.body).toMatchObject({ ok: true, approval: { id: 'req-1', status: 'allowed' } })
  })
})
