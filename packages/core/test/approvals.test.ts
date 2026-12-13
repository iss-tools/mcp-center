import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApprovalQueue } from '../src/approvals/index.js'

function input(over: Partial<Parameters<ApprovalQueue['request']>[0]> = {}) {
  return {
    tool: 'local__sh_run',
    operation: 'execute' as const,
    serverId: 'local',
    cwd: '/tmp',
    reason: '命中命令策略 ask-git-push',
    command: 'git push',
    ...over
  }
}

describe('审批队列', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('挂起的请求进入待处理列表，批准后 resolve 为 true', async () => {
    const queue = new ApprovalQueue()
    const { approval, wait } = queue.request(input(), 30_000)

    expect(queue.count()).toBe(1)
    expect(queue.pendingList()).toHaveLength(1)
    expect(approval.status).toBe('pending')

    const resolved = queue.resolve(approval.id, true)
    expect(resolved?.status).toBe('allowed')
    await expect(wait).resolves.toBe(true)
    expect(queue.count()).toBe(0)
    expect(queue.historyList()[0]?.status).toBe('allowed')
  })

  it('拒绝时 resolve 为 false，并留在历史里', async () => {
    const queue = new ApprovalQueue()
    const { approval, wait } = queue.request(input(), 30_000)

    queue.resolve(approval.id, false)
    await expect(wait).resolves.toBe(false)
    expect(queue.historyList()[0]?.status).toBe('denied')
  })

  it('无人处理时按超时置为 expired', async () => {
    const queue = new ApprovalQueue()
    const { wait, approval } = queue.request(input(), 5_000)

    await vi.advanceTimersByTimeAsync(5_000)
    await expect(wait).resolves.toBe(false)
    expect(queue.count()).toBe(0)
    expect(queue.historyList()[0]?.status).toBe('expired')
    // 已经结束的请求再点批准不应产生第二次结果
    expect(queue.resolve(approval.id, true)).toBeNull()
  })

  it('重复 resolve 只有第一次生效', async () => {
    const queue = new ApprovalQueue()
    const { approval, wait } = queue.request(input(), 30_000)

    expect(queue.resolve(approval.id, true)?.status).toBe('allowed')
    expect(queue.resolve(approval.id, false)).toBeNull()
    await expect(wait).resolves.toBe(true)
    expect(queue.historyList()).toHaveLength(1)
  })

  it('创建与结束都会通知订阅者，且订阅者抛错不影响队列', async () => {
    const queue = new ApprovalQueue()
    const created: string[] = []
    const settled: string[] = []
    queue.onRequest(() => {
      throw new Error('listener boom')
    })
    queue.onRequest((request) => created.push(request.id))
    queue.onResolved((request) => settled.push(request.status))

    const { approval } = queue.request(input(), 30_000)
    queue.resolve(approval.id, true)

    expect(created).toEqual([approval.id])
    expect(settled).toEqual(['allowed'])
  })

  it('历史最多保留 60 条，最近的排在最前', async () => {
    const queue = new ApprovalQueue()
    const ids: string[] = []
    for (let i = 0; i < 65; i += 1) {
      const { approval } = queue.request(input({ reason: `第 ${i} 次` }), 30_000)
      ids.push(approval.id)
      queue.resolve(approval.id, true)
    }

    const history = queue.historyList(100)
    expect(history).toHaveLength(60)
    expect(history[0]?.id).toBe(ids[64])
  })
})
