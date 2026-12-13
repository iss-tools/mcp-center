import { describe, expect, it } from 'vitest'
import type { CatalogTool, Endpoint } from '@iss-ai/mcp-center-shared'
import { defaultEndpoints } from '@iss-ai/mcp-center-shared'
import { assertSingleStdio, buildView, endpointSlug, viewTools } from '../src/endpoint/index.js'

function endpoint(patch: Partial<Endpoint> = {}): Endpoint {
  return { ...defaultEndpoints('2026-01-01T00:00:00.000Z')[0], ...patch }
}

function tool(serverId: string, name: string): CatalogTool {
  return {
    serverId,
    serverName: serverId,
    tool: name,
    qualified: `${serverId}__${name}`,
    description: '',
    inputSchema: { type: 'object' }
  }
}

const catalog = [
  tool('files', 'fs_read'),
  tool('files', 'fs_delete'),
  tool('git', 'git_status'),
  tool('shell', 'sh_run')
]

describe('出口视图投影', () => {
  it('单源出口去前缀，多源出口保留限定名', () => {
    const single = buildView(endpoint({ sources: ['files'] }), catalog)
    expect(single.naming).toBe('flat')
    expect(viewTools(single, catalog).map((item) => item.qualified)).toEqual(['fs_read', 'fs_delete'])

    const multi = buildView(endpoint({ sources: ['files', 'git'] }), catalog)
    expect(multi.naming).toBe('qualified')
    expect(viewTools(multi, catalog).map((item) => item.qualified)).toEqual([
      'files__fs_read',
      'files__fs_delete',
      'git__git_status'
    ])
  })

  it('全量出口包含目录里的每个源', () => {
    const view = buildView(endpoint({ sources: '*' }), catalog)
    expect(view.sources).toEqual(['files', 'git', 'shell'])
    expect(viewTools(view, catalog)).toHaveLength(4)
  })

  it('出口级过滤在源裁剪之后再收一层', () => {
    const view = buildView(endpoint({ sources: ['files'], tools: { deny: ['fs_delete'] } }), catalog)
    expect(viewTools(view, catalog).map((item) => item.tool)).toEqual(['fs_read'])
  })

  it('投影不改动原目录对象', () => {
    const view = buildView(endpoint({ sources: ['files'] }), catalog)
    viewTools(view, catalog)
    expect(catalog[0].qualified).toBe('files__fs_read')
  })

  it('空目录时源列表与工具列表都为空', () => {
    const view = buildView(endpoint({ sources: '*' }), [])
    expect(view.sources).toEqual([])
    // 一个源都没有时 auto 认为是单源，按 flat 处理并不影响结果（没有工具）。
    expect(viewTools(view, [])).toEqual([])
  })
})

describe('出口约束', () => {
  it('两个启用的出口都声明 stdio 时报错', () => {
    const endpoints = [
      endpoint({ id: 'all', transports: ['stdio'] }),
      endpoint({ id: 'coding', transports: ['stdio'] })
    ]
    expect(() => assertSingleStdio(endpoints)).toThrow(/stdio 出口只能有一个/)
  })

  it('停用的出口不占用 stdio', () => {
    const endpoints = [
      endpoint({ id: 'all', transports: ['stdio'] }),
      endpoint({ id: 'coding', enabled: false, transports: ['stdio'] })
    ]
    expect(assertSingleStdio(endpoints)).toHaveLength(2)
  })

  it('从名字推导 id，中文名退化成随机短 id', () => {
    expect(endpointSlug('Coding Tools')).toBe('coding-tools')
    expect(endpointSlug('编码工具')).toMatch(/^ep-[a-z0-9]{6}$/)
    expect(endpointSlug(undefined)).toMatch(/^ep-/)
  })
})
