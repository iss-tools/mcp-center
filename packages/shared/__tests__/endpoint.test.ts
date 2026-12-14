import { describe, expect, it } from 'vitest'
import {
  defaultEndpoints,
  effectiveNaming,
  endpointAllowsTool,
  normalizeEndpoint,
  normalizeEndpoints,
  resolveEndpointSources,
  serverEndpoint,
  stdioEndpointOf,
  type Endpoint
} from '../src/endpoint.js'

function entry(patch: Record<string, unknown> = {}) {
  return {
    id: 'files',
    name: '文件工具',
    transport: 'builtin' as const,
    enabled: true,
    expose: true,
    timeoutMs: 120_000,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch
  }
}

function endpoint(patch: Partial<Endpoint> = {}): Endpoint {
  return { ...defaultEndpoints('2026-01-01T00:00:00.000Z')[0], ...patch }
}

describe('出口归一化', () => {
  it('缺省值：全部源、自动命名、三种通道全开', () => {
    const next = normalizeEndpoint({ id: 'coding' })
    expect(next).toMatchObject({ id: 'coding', sources: '*', naming: 'auto', enabled: true })
    expect(next.transports).toEqual(['stdio', 'relay', 'http'])
  })

  it('非法 id 与空通道直接报错', () => {
    expect(() => normalizeEndpoint({ id: '1bad' })).toThrow(/出口 id/)
    expect(() => normalizeEndpoint({ id: 'coding', transports: [] })).toThrow(/至少要挂一种传输/)
    expect(() => normalizeEndpoint({ id: 'coding', transports: ['carrier-pigeon'] })).toThrow(/至少要挂一种传输/)
  })

  it('通道去重且保持声明顺序', () => {
    const next = normalizeEndpoint({ id: 'coding', transports: ['http', 'relay', 'http'] })
    expect(next.transports).toEqual(['http', 'relay'])
  })

  it('局部更新沿用未提交的字段与创建时间', () => {
    const previous = normalizeEndpoint({ id: 'coding', name: '编码', sources: ['files'] })
    const next = normalizeEndpoint({ enabled: false }, previous)
    expect(next.id).toBe('coding')
    expect(next.name).toBe('编码')
    expect(next.sources).toEqual(['files'])
    expect(next.enabled).toBe(false)
    expect(next.createdAt).toBe(previous.createdAt)
  })

  it('显式提交空值时清空 description / sources / tools.allow / tools.deny', () => {
    const previous = normalizeEndpoint({
      id: 'coding',
      name: '编码',
      description: '旧描述',
      sources: ['files', 'git'],
      tools: { allow: ['fs_*'], deny: ['fs_delete'] }
    })
    const cleared = normalizeEndpoint(
      {
        description: '',
        sources: [],
        tools: { allow: [], deny: [] }
      },
      previous
    )
    expect(cleared.description).toBeUndefined()
    expect(cleared.sources).toEqual([])
    expect(cleared.tools).toBeUndefined()

    const partialTools = normalizeEndpoint({ tools: { deny: [] } }, previous)
    expect(partialTools.tools).toEqual({ allow: ['fs_*'], deny: undefined })
  })

  it('列表里单条写坏只丢这一条，重复 id 只留第一条', () => {
    const endpoints = normalizeEndpoints(
      [{ id: 'coding', name: '编码', sources: ['files'] }, { id: 'BAD ID' }, { id: 'coding', name: '重复' }],
      defaultEndpoints()
    )
    expect(endpoints.map((item) => item.id)).toEqual(['coding'])
    expect(endpoints[0].name).toBe('编码')
  })

  it('列表不是数组时回退到默认出口', () => {
    const fallback = defaultEndpoints()
    expect(normalizeEndpoints('not-an-array', fallback)).toBe(fallback)
  })
})

describe('出口视图', () => {
  it('星号展开成全部源，未知源被静默跳过', () => {
    expect(resolveEndpointSources(endpoint({ sources: '*' }), ['files', 'git'])).toEqual(['files', 'git'])
    expect(resolveEndpointSources(endpoint({ sources: ['files', 'ghost'] }), ['files', 'git'])).toEqual(['files'])
  })

  it('自动命名按源数决定：单源去前缀，多源带前缀', () => {
    expect(effectiveNaming(endpoint({ naming: 'auto' }), 1)).toBe('flat')
    expect(effectiveNaming(endpoint({ naming: 'auto' }), 2)).toBe('qualified')
  })

  it('显式命名不受源数影响', () => {
    expect(effectiveNaming(endpoint({ naming: 'flat' }), 3)).toBe('flat')
    expect(effectiveNaming(endpoint({ naming: 'qualified' }), 1)).toBe('qualified')
  })

  it('工具过滤：deny 优先于 allow，支持裸名和 serverId__tool 限定名', () => {
    expect(endpointAllowsTool(endpoint(), 'fs_read')).toBe(true)
    const filtered = endpoint({ tools: { allow: ['fs_*', 'git_*'] } })
    expect(endpointAllowsTool(filtered, 'fs_read')).toBe(true)
    expect(endpointAllowsTool(filtered, 'sh_run')).toBe(false)
    const denied = endpoint({ tools: { allow: ['fs_*'], deny: ['fs_delete'] } })
    expect(endpointAllowsTool(denied, 'fs_delete')).toBe(false)
    expect(endpointAllowsTool(denied, 'fs_read')).toBe(true)

    const scoped = endpoint({ tools: { deny: ['files__fs_delete', 'shell__*'] } })
    expect(endpointAllowsTool(scoped, 'fs_delete', 'files')).toBe(false)
    expect(endpointAllowsTool(scoped, 'fs_delete', 'other')).toBe(true)
    expect(endpointAllowsTool(scoped, 'fs_read', 'files')).toBe(true)
    expect(endpointAllowsTool(scoped, 'sh_run', 'shell')).toBe(false)
  })

  it('stdio 只能被一个启用的出口声明', () => {
    const endpoints = [
      endpoint({ id: 'all', transports: ['stdio'] }),
      endpoint({ id: 'coding', transports: ['stdio'] })
    ]
    expect(stdioEndpointOf(endpoints)?.id).toBe('all')
    expect(stdioEndpointOf([endpoint({ id: 'x', enabled: false, transports: ['stdio'] })])).toBeUndefined()
  })
})

describe('MCP 自带出口', () => {
  it('单源、扁平命名、只挂 http：客户端拿到的就是裸工具名', () => {
    const derived = serverEndpoint(entry())
    expect(derived).toMatchObject({ id: 'files', sources: ['files'], naming: 'flat', transports: ['http'] })
  })

  it('停用或未暴露的 MCP，地址不可用', () => {
    expect(serverEndpoint(entry({ enabled: false })).enabled).toBe(false)
    expect(serverEndpoint(entry({ expose: false })).enabled).toBe(false)
    expect(serverEndpoint(entry()).enabled).toBe(true)
  })

  it('继承注册项的名字与时间戳，不自己造时间', () => {
    const derived = serverEndpoint(entry({ name: '改名后', updatedAt: '2026-02-02T00:00:00.000Z' }))
    expect(derived.name).toBe('改名后')
    expect(derived.createdAt).toBe('2026-01-01T00:00:00.000Z')
    expect(derived.updatedAt).toBe('2026-02-02T00:00:00.000Z')
  })
})
