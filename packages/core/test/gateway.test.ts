import { describe, expect, it, vi } from 'vitest'
import type { ServerEntry } from '@iss-ai/mcp-center-shared'
import { Gateway } from '../src/gateway/index.js'
import { PolicyError } from '../src/pipeline/index.js'

const okResult = { content: [{ type: 'text' as const, text: 'ok' }] }

function entry(over: Partial<ServerEntry> = {}): ServerEntry {
  return {
    id: 'echo',
    name: '回显',
    transport: 'stdio',
    enabled: true,
    expose: true,
    command: 'node',
    timeoutMs: 60_000,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over
  }
}

interface Setup {
  entries?: ServerEntry[]
  catalog?: unknown[]
  call?: () => Promise<unknown>
  /**
   * 管线替身：默认只放行并执行 `fn`。网关把判定与调用一起交给 `run`，
   * 这样「先判定后执行」的顺序由管线保证，网关不再自己拼。
   */
  deny?: string
  workspace?: string
}

function setup(options: Setup = {}) {
  const entries = options.entries ?? [entry()]
  const callTool = vi.fn(options.call ?? (async () => okResult))
  const run = vi.fn(async (_call: unknown, fn: () => Promise<unknown>) => {
    if (options.deny) throw new PolicyError(options.deny, 'denied')
    return fn()
  })
  const invalidate = vi.fn(async () => undefined)
  const log = vi.fn()
  const workspace = options.workspace ?? '/workspace'

  const gateway = new Gateway({
    registry: { get: (id: string) => entries.find((item) => item.id === id) } as never,
    discovery: {
      catalog: () => options.catalog ?? [],
      upstreamFor: async () => ({ callTool }),
      invalidate
    } as never,
    pipeline: { run } as never,
    logger: { log } as never,
    workspace: () => workspace
  })

  return { gateway, callTool, run, invalidate, log }
}

describe('网关调用', () => {
  it('目录原样来自发现层', () => {
    const catalog = [{ qualified: 'echo__echo' }]
    const { gateway } = setup({ catalog })
    expect(gateway.listTools()).toBe(catalog)
    expect(gateway.toolNames()).toEqual(['echo__echo'])
  })

  it('工具名格式不对 / 上游未注册时直接返回错误', async () => {
    const { gateway, callTool } = setup()

    const bad = await gateway.callTool('fs_read', {})
    expect(bad.isError).toBe(true)
    expect(bad.content?.[0]).toMatchObject({ text: expect.stringContaining('网关工具名格式为 serverId__tool') })

    const missing = await gateway.callTool('nope__x', {})
    expect(missing.content?.[0]).toMatchObject({ text: '未注册的 MCP：nope' })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('停用 / 未暴露 / 超出工具范围都拒绝，且不触达上游', async () => {
    const disabled = setup({ entries: [entry({ enabled: false, transport: 'builtin' })] })
    expect((await disabled.gateway.callTool('echo__echo', {})).content?.[0]).toMatchObject({
      text: 'MCP echo 已停用'
    })

    const hidden = setup({ entries: [entry({ expose: false })] })
    expect((await hidden.gateway.callTool('echo__echo', {})).content?.[0]).toMatchObject({
      text: 'MCP echo 未对外暴露'
    })

    const filtered = setup({ entries: [entry({ tools: { allow: ['read_*'] } })] })
    expect((await filtered.gateway.callTool('echo__write_file', {})).content?.[0]).toMatchObject({
      text: '工具 write_file 不在 MCP echo 的暴露范围内'
    })
    expect(filtered.callTool).not.toHaveBeenCalled()

    const denied = setup({ entries: [entry({ tools: { allow: ['*'], deny: ['delete_*'] } })] })
    expect((await denied.gateway.callTool('echo__delete_all', {})).isError).toBe(true)
  })

  it('调试调用跳过暴露与白名单，但仍拒绝停用的 MCP', async () => {
    const hidden = setup({ entries: [entry({ expose: false })] })
    expect(await hidden.gateway.callTool('echo__echo', { text: 'hi' }, undefined, { debug: true })).toEqual(okResult)
    expect(hidden.callTool).toHaveBeenCalledWith('echo', { text: 'hi' })

    const filtered = setup({ entries: [entry({ tools: { allow: ['read_*'] } })] })
    expect(await filtered.gateway.callTool('echo__write_file', {}, undefined, { debug: true })).toEqual(okResult)

    const disabled = setup({ entries: [entry({ enabled: false })] })
    expect((await disabled.gateway.callTool('echo__echo', {}, undefined, { debug: true })).content?.[0]).toMatchObject({
      text: 'MCP echo 已停用'
    })
  })

  it('带出口视图时调试标记不生效：模拟客户端要按真实规则挡', async () => {
    const { gateway, callTool } = setup({ entries: [entry({ expose: false })] })
    const view = {
      endpoint: { id: 'all', name: '全部', enabled: true, sources: ['echo'], transports: ['http'] },
      sources: ['echo'],
      naming: 'qualified'
    } as never

    const result = await gateway.callTool('echo__echo', {}, view, { debug: true })
    expect(result.content?.[0]).toMatchObject({ text: 'MCP echo 未对外暴露' })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('内置执行器同样经过管线判定，但不重复记网关照审计', async () => {
    const { gateway, run, log, callTool } = setup({ entries: [entry({ id: 'local', transport: 'builtin' })] })

    const result = await gateway.callTool('local__fs_read', { path: 'a.txt' })
    expect(result).toEqual(okResult)
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls[0]?.[0]).toMatchObject({ serverId: 'local', tool: 'fs_read', transport: 'builtin' })
    expect(log).not.toHaveBeenCalled()
    expect(callTool).toHaveBeenCalledWith('fs_read', { path: 'a.txt' })
  })

  it('远程上游先过管线，再调用并记审计', async () => {
    const { gateway, run, log } = setup()

    await gateway.callTool('echo__echo', { text: 'hi' })
    expect(run).toHaveBeenCalledTimes(1)
    expect(run.mock.calls[0]?.[0]).toMatchObject({
      serverId: 'echo',
      tool: 'echo',
      qualifiedTool: 'echo__echo',
      transport: 'stdio',
      arguments: { text: 'hi' }
    })
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]?.[0]).toMatchObject({ level: 'info', serverId: 'echo', tool: 'echo__echo' })
  })

  it('判定上下文里的 cwd 是工作区，不是中心进程的 cwd', async () => {
    const { gateway, run } = setup({ workspace: '/srv/workspace' })

    await gateway.callTool('echo__echo', {})
    expect(run.mock.calls[0]?.[0]).toMatchObject({ cwd: '/srv/workspace' })
  })

  it('策略拒绝时原样透出原因，且不调用上游', async () => {
    const { gateway, callTool } = setup({ deny: '策略拒绝：需要人工确认' })

    const result = await gateway.callTool('echo__echo', {})
    expect(result.isError).toBe(true)
    expect(result.content?.[0]).toMatchObject({ text: '策略拒绝：需要人工确认' })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('传输异常时包成可读错误，并丢弃坏连接等待重建', async () => {
    const { gateway, invalidate, log } = setup({
      call: async () => {
        throw new Error('stdout closed')
      }
    })

    const result = await gateway.callTool('echo__echo', {})
    expect(result.content?.[0]).toMatchObject({
      text: 'MCP echo 调用 echo 失败：stdout closed'
    })
    expect(invalidate).toHaveBeenCalledWith('echo')
    expect(log.mock.calls[0]?.[0]).toMatchObject({ level: 'error' })
  })

  it('上游返回 isError 时按 warn 记审计，但结果照常返回', async () => {
    const failed = { content: [{ type: 'text' as const, text: 'boom' }], isError: true }
    const { gateway, log } = setup({ call: async () => failed })

    const result = await gateway.callTool('echo__echo', {})
    expect(result).toBe(failed)
    expect(log.mock.calls[0]?.[0]).toMatchObject({ level: 'warn' })
  })

  it('多源 flat 出口按目录顺序解析裸工具名，单源 flat 出口在目录为空时支持懒连接回退', async () => {
    const filesEntry = entry({ id: 'files', name: '文件' })
    const gitEntry = entry({ id: 'git', name: 'Git' })
    const catalog = [
      {
        serverId: 'files',
        serverName: '文件',
        tool: 'fs_read',
        qualified: 'files__fs_read',
        description: '',
        inputSchema: {}
      },
      {
        serverId: 'git',
        serverName: 'Git',
        tool: 'git_status',
        qualified: 'git__git_status',
        description: '',
        inputSchema: {}
      }
    ]
    const multi = setup({ entries: [filesEntry, gitEntry], catalog })
    const multiFlatView = {
      endpoint: {
        id: 'flat-all',
        name: '扁平',
        enabled: true,
        sources: ['files', 'git'],
        naming: 'flat',
        transports: ['http']
      },
      sources: ['files', 'git'],
      naming: 'flat'
    } as never

    expect(await multi.gateway.callTool('git_status', {}, multiFlatView)).toEqual(okResult)
    expect(multi.callTool).toHaveBeenCalledWith('git_status', {})

    // 目录为空时的单源 flat 视图：不含 __ 的裸名回退到唯一源以触发懒连接
    const lazy = setup({ entries: [filesEntry], catalog: [] })
    const singleFlatView = {
      endpoint: { id: 'files', name: '文件', enabled: true, sources: ['files'], naming: 'flat', transports: ['http'] },
      sources: ['files'],
      naming: 'flat'
    } as never
    expect(await lazy.gateway.callTool('fs_read', { path: 'a.txt' }, singleFlatView)).toEqual(okResult)
    expect(lazy.callTool).toHaveBeenCalledWith('fs_read', { path: 'a.txt' })
  })
})
