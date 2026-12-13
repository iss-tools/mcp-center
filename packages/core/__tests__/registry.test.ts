import { describe, expect, it } from 'vitest'
import type { ServerEntry } from '@iss-ai/mcp-center-shared'
import { ServerRegistry } from '../src/registry/index.js'
import { defaultServers, normalizeServers, parseServerInput } from '../src/registry/normalize.js'

/** 测试里的「内置源」替身：真实 id 由应用层装配，这里只需要一条合法的。 */
const builtins = [
  { id: 'files', name: '文件工具集' },
  { id: 'git', name: 'Git 工具集' }
]
const local: ServerEntry = defaultServers(undefined, builtins)[0]

describe('注册项归一化', () => {
  it('每个内置源各生成一条 builtin 注册项，id 用源的 id', () => {
    const servers = defaultServers(undefined, builtins)
    expect(servers).toHaveLength(2)
    expect(servers.map((entry) => entry.id)).toEqual(['files', 'git'])
    expect(servers[0]).toMatchObject({ transport: 'builtin', enabled: true, expose: true })
    expect(servers[0].name).toBe('文件工具集')
    expect(servers[0].timeoutMs).toBeUndefined()
  })

  it('没有装配任何内置源时不生成注册项', () => {
    expect(defaultServers()).toEqual([])
  })

  it('stdio 上游保留命令与参数，并丢掉 http 字段', () => {
    const entry = parseServerInput(
      {
        id: 'Echo',
        name: '回显',
        transport: 'stdio',
        command: 'node',
        args: ['a.mjs', ' '],
        env: { TOKEN: 'x', DROP: 1 },
        url: 'https://ignored.example.com/mcp',
        timeoutMs: 5000
      },
      { existing: [local] }
    )

    expect(entry.id).toBe('echo') // id 统一小写
    expect(entry.command).toBe('node')
    expect(entry.args).toEqual(['a.mjs'])
    expect(entry.env).toEqual({ TOKEN: 'x' }) // 非字符串值被过滤
    expect(entry.url).toBeUndefined()
    expect(entry.timeoutMs).toBe(5000)
  })

  it('http 上游只要合法地址，并丢掉命令字段', () => {
    const entry = parseServerInput(
      {
        id: 'docs',
        transport: 'http',
        url: 'https://mcp.example.com/mcp',
        headers: { Authorization: 'Bearer t' },
        command: 'node'
      },
      { existing: [local] }
    )

    expect(entry.url).toBe('https://mcp.example.com/mcp')
    expect(entry.headers).toEqual({ Authorization: 'Bearer t' })
    expect(entry.command).toBeUndefined()
  })

  it('缺少必填字段与非法 id 直接报错', () => {
    expect(() =>
      parseServerInput({ id: '1bad', transport: 'http', url: 'https://a.com/mcp' }, { existing: [] })
    ).toThrow(/id 只能是/)
    expect(() => parseServerInput({ id: 'echo', transport: 'stdio' }, { existing: [] })).toThrow(/需要 command/)
    expect(() => parseServerInput({ id: 'docs', transport: 'http', url: 'ftp://a.com' }, { existing: [] })).toThrow(
      /http\(s\) 地址/
    )
    expect(() =>
      parseServerInput(
        { id: 'echo', transport: 'stdio', command: 'node' },
        { existing: [local, { ...local, id: 'echo' }] }
      )
    ).toThrow(/已存在/)
    // builtin 不再限定单个 id：引用了没装配的源不会在解析阶段报错，
    // 由发现层把它标成 error 并说明原因。
    expect(parseServerInput({ id: 'custom', transport: 'builtin' }, { existing: [] })).toMatchObject({
      id: 'custom',
      transport: 'builtin'
    })
  })

  it('超时被夹在 1s–600s，留空或非法值清除为未覆盖（沿用系统默认）', () => {
    const build = (timeoutMs: unknown): number | undefined =>
      parseServerInput({ id: 'echo', transport: 'stdio', command: 'node', timeoutMs }, { existing: [] }).timeoutMs

    expect(build(10)).toBe(1000)
    expect(build(10_000_000)).toBe(600_000)
    expect(build('abc')).toBeUndefined()
    expect(build(undefined)).toBeUndefined()
    expect(build(null)).toBeUndefined()
    expect(build('')).toBeUndefined()
  })

  it('工具过滤只保留非空模式', () => {
    const entry = parseServerInput(
      { id: 'echo', transport: 'stdio', command: 'node', tools: { allow: ['read_*', ' '], deny: [] } },
      { existing: [] }
    )
    expect(entry.tools).toEqual({ allow: ['read_*'], deny: undefined })
  })

  it('配置里的坏条目被跳过，其余照常生效', () => {
    const fallback = defaultServers(undefined, builtins)
    const entries = normalizeServers(
      [
        { id: 'good', transport: 'stdio', command: 'node' },
        { id: 'bad id', transport: 'stdio', command: 'node' },
        { id: 'nourl', transport: 'http' }
      ],
      fallback
    )

    expect(entries.map((entry) => entry.id)).toEqual(['good'])
    expect(normalizeServers('not-an-array', fallback)).toBe(fallback)
  })

  it('批量注册：同批重名报错，且一条都不写', () => {
    const registry = new ServerRegistry([], () => undefined)
    expect(() =>
      registry.addMany([
        { id: 'echo', transport: 'stdio', command: 'node' },
        { id: 'echo', transport: 'stdio', command: 'node' }
      ])
    ).toThrow(/已存在/)
    expect(registry.list()).toEqual([])
  })

  it('批量注册：成功时按顺序追加，已有条目不受影响', () => {
    const first = parseServerInput({ id: 'files', transport: 'builtin' }, { existing: [] })
    const registry = new ServerRegistry([first], () => undefined)
    const added = registry.addMany([
      { id: 'fs2', transport: 'stdio', command: 'node' },
      { id: 'remote', transport: 'http', url: 'https://example.com/mcp' }
    ])

    expect(added.map((entry) => entry.id)).toEqual(['fs2', 'remote'])
    expect(registry.list().map((entry) => entry.id)).toEqual(['files', 'fs2', 'remote'])
  })

  it('局部更新沿用未提交的字段与创建时间', () => {
    const previous = parseServerInput(
      { id: 'echo', name: '回显', transport: 'stdio', command: 'node', args: ['a.mjs'], timeoutMs: 5000 },
      { existing: [] }
    )
    const next = parseServerInput({ expose: false }, { existing: [previous], previous })

    expect(next.id).toBe('echo')
    expect(next.name).toBe('回显')
    expect(next.command).toBe('node')
    expect(next.args).toEqual(['a.mjs'])
    expect(next.timeoutMs).toBe(5000)
    expect(next.expose).toBe(false)
    expect(next.createdAt).toBe(previous.createdAt)
  })

  it('内置源的 transport 锁死：只能改开关与超时，改成 stdio / http 无效', () => {
    const next = parseServerInput(
      { transport: 'stdio', command: 'node', url: 'https://a.com/mcp', enabled: false, timeoutMs: 5000 },
      { existing: [local], previous: local }
    )

    expect(next.transport).toBe('builtin')
    expect(next.command).toBeUndefined()
    expect(next.url).toBeUndefined()
    expect(next.enabled).toBe(false)
    expect(next.timeoutMs).toBe(5000)
  })

  it('显式提交空集合等于清空：env / headers / args 不会被旧值复活', () => {
    const stdio = parseServerInput(
      { id: 'echo', transport: 'stdio', command: 'node', args: ['a.mjs'], env: { TOKEN: 'x' }, timeoutMs: 8000 },
      { existing: [] }
    )
    const cleared = parseServerInput(
      { args: [], env: {}, cwd: '', timeoutMs: null },
      { existing: [stdio], previous: stdio }
    )
    expect(cleared.args).toBeUndefined()
    expect(cleared.env).toBeUndefined()
    expect(cleared.cwd).toBeUndefined()
    expect(cleared.timeoutMs).toBeUndefined()
    expect(cleared.command).toBe('node')

    const remote = parseServerInput(
      { id: 'docs', transport: 'http', url: 'https://a.com/mcp', headers: { Authorization: 't' } },
      { existing: [] }
    )
    expect(parseServerInput({ headers: {} }, { existing: [remote], previous: remote }).headers).toBeUndefined()

    const withMeta = parseServerInput(
      {
        id: 'meta',
        transport: 'stdio',
        command: 'node',
        description: '旧说明',
        tags: ['a', 'b'],
        tools: { allow: ['read_*'], deny: ['delete_*'] }
      },
      { existing: [] }
    )
    const clearedMeta = parseServerInput(
      { description: '', tags: [], tools: { allow: [], deny: [] } },
      { existing: [withMeta], previous: withMeta }
    )
    expect(clearedMeta.description).toBeUndefined()
    expect(clearedMeta.tags).toBeUndefined()
    expect(clearedMeta.tools).toBeUndefined()
  })
})
