import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerEntry } from '@iss-ai/mcp-center-shared'
import type { UpstreamTool } from '../src/upstream/index.js'

const created: FakeUpstream[] = []
let failNextCreate = false

class FakeUpstream {
  readonly transport = 'stdio' as const
  readonly selfGuarded = false
  readonly tools: UpstreamTool[] = [{ name: 'echo', inputSchema: { type: 'object' } }]
  closed = false
  failList = false
  hold = false
  listCalls = 0
  private gates: Array<() => void> = []
  private listener?: () => void

  constructor(readonly id: string) {}

  onToolsChanged(listener: () => void): void {
    this.listener = listener
  }

  async listTools(): Promise<UpstreamTool[]> {
    this.listCalls += 1
    if (this.failList) throw new Error('清单拉取失败')
    if (this.hold) await new Promise<void>((resolve) => this.gates.push(resolve))
    return [...this.tools]
  }

  /** 放行被 hold 挂起的 listTools，用于构造并发通知。 */
  release(): void {
    this.hold = false
    for (const gate of this.gates.splice(0)) gate()
  }

  async callTool() {
    return { content: [{ type: 'text' as const, text: 'ok' }] }
  }

  async close(): Promise<void> {
    this.closed = true
  }

  /** 模拟上游上报 notifications/tools/list_changed。 */
  emit(): void {
    this.listener?.()
  }
}

vi.mock('../src/upstream/index.js', () => ({
  isUnauthorizedError: () => false,
  createUpstream: (entry: ServerEntry) => {
    const upstream = new FakeUpstream(entry.id)
    if (failNextCreate) {
      failNextCreate = false
      upstream.failList = true
    }
    created.push(upstream)
    return upstream
  }
}))

const { Discovery } = await import('../src/discovery/index.js')

function entry(over: Partial<ServerEntry> = {}): ServerEntry {
  return {
    id: 'echo',
    name: '回显',
    transport: 'stdio',
    enabled: true,
    expose: true,
    command: 'node',
    timeoutMs: 5_000,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over
  }
}

function setup(entries: ServerEntry[] = [entry()]) {
  const onChange = vi.fn()
  const log = vi.fn()
  const discovery = new Discovery({
    entries: () => entries,
    onChange,
    log,
    builtin: {} as never
  })
  return { discovery, onChange, log, entries }
}

describe('发现层的清单热更新', () => {
  beforeEach(() => {
    created.length = 0
    failNextCreate = false
  })

  it('注册后的连接也订阅清单变化，通知到达时自动补齐目录且不重连', async () => {
    const { discovery } = setup()
    await discovery.refresh('echo')
    expect(created).toHaveLength(1)
    const upstream = created[0]!

    upstream.tools.push({ name: 'dynamic', inputSchema: { type: 'object' } })
    upstream.emit()

    await vi.waitFor(() => expect(discovery.toolNames()).toContain('echo__dynamic'))
    expect(created).toHaveLength(1)
    expect(upstream.closed).toBe(false)
    expect(discovery.state('echo')?.toolCount).toBe(2)
  })

  it('热更新失败时置为 error，但保留已有目录', async () => {
    const { discovery } = setup()
    await discovery.refresh('echo')
    const upstream = created[0]!

    upstream.failList = true
    upstream.emit()

    await vi.waitFor(() => expect(discovery.state('echo')?.status).toBe('error'))
    expect(discovery.state('echo')?.lastError).toContain('清单拉取失败')
    expect(discovery.toolNames()).toEqual(['echo__echo'])
  })

  it('连接被丢弃后，旧实例的通知不再写回目录', async () => {
    const { discovery } = setup()
    await discovery.refresh('echo')
    const stale = created[0]!

    await discovery.invalidate('echo')
    stale.tools.push({ name: 'ghost', inputSchema: { type: 'object' } })
    stale.emit()
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(discovery.toolNames()).not.toContain('echo__ghost')
  })

  it('连续通知不叠加重拉：上一次未完成时后续通知直接忽略', async () => {
    const { discovery } = setup()
    await discovery.refresh('echo')
    const upstream = created[0]!
    const before = upstream.listCalls

    upstream.hold = true
    upstream.tools.push({ name: 'batch', inputSchema: { type: 'object' } })
    upstream.emit()
    upstream.emit()
    upstream.emit()
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(upstream.listCalls).toBe(before + 1)
    upstream.release()
    await vi.waitFor(() => expect(discovery.toolNames()).toContain('echo__batch'))
  })

  it('并发 upstreamFor 去重，只建立一条连接', async () => {
    const item = entry()
    const { discovery } = setup([item])
    // 在首次 createUpstream 之前通过 hold 拦截无法直接控制实例，先通过 listTools 异步微任务即可验证同 tick 并发去重
    const [a, b] = await Promise.all([discovery.upstreamFor(item), discovery.upstreamFor(item)])
    expect(a).toBe(b)
    expect(created).toHaveLength(1)
  })

  it('sync 对纯元数据编辑不重连，仅连接字段变化时才重连', async () => {
    const entries = [entry({ name: '旧名', description: '旧描述' })]
    const { discovery } = setup(entries)
    await discovery.refresh('echo')
    expect(created).toHaveLength(1)
    const first = created[0]!

    const before = [...entries]
    entries[0] = entry({ name: '新名', description: '新描述', tags: ['tag1'], tools: { deny: ['x'] } })
    await discovery.sync(before)
    expect(created).toHaveLength(1)
    expect(first.closed).toBe(false)

    const beforeConn = [...entries]
    entries[0] = entry({ name: '新名', args: ['--port=1'] })
    await discovery.sync(beforeConn)
    expect(created).toHaveLength(2)
    expect(first.closed).toBe(true)
  })

  it('refreshOnce 失败时会关闭已创建的 upstream，连接期间被移除也不会复活', async () => {
    failNextCreate = true
    const { discovery } = setup()
    const state = await discovery.refresh('echo')
    expect(state.status).toBe('error')
    expect(created[0]?.closed).toBe(true)

    const entries = [entry()]
    const { discovery: disc2 } = setup(entries)
    const p = disc2.upstreamFor(entries[0]!)
    const instance = created.at(-1)!
    const before = [...entries]
    entries.length = 0
    await disc2.sync(before)
    await expect(p).rejects.toThrow(/已被停用或移除/)
    expect(instance.closed).toBe(true)
    expect(disc2.state('echo')).toBeUndefined()
  })
})
