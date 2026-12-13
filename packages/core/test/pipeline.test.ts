import { describe, expect, it, vi } from 'vitest'
import { PluginHost, type CallContext, type GuardResult } from '@iss-ai/mcp-center-plugin-sdk'
import { Pipeline, PolicyError } from '../src/pipeline/index.js'

const bucket: CallContext = {
  serverId: 'shell',
  serverName: '命令',
  transport: 'builtin',
  tool: 'sh_run',
  qualifiedTool: 'shell__sh_run',
  arguments: {},
  cwd: '/workspace'
}

const remoteCall: CallContext = {
  ...bucket,
  serverId: 'b-files',
  serverName: '远端',
  transport: 'http',
  tool: 'delete_file',
  qualifiedTool: 'b-files__delete_file'
}

interface Harness {
  pipeline: Pipeline
  requests: { tool: string; reason: string; ruleId?: string; command?: string; targetPath?: string }[]
  logs: { decision?: string; ruleId?: string; approved?: boolean }[]
}

/**
 * 用真实管线 + 替身插件：插件按阶段给出不同结论，正好覆盖「网关段」与「执行器段」
 * 合并时最容易被写错的两个点——结论取最严、审批只排一次。
 */
function harness(decide: (context: CallContext) => GuardResult, approve = true): Harness {
  const requests: Harness['requests'] = []
  const logs: Harness['logs'] = []

  const host = new PluginHost([
    {
      name: 'test-guard',
      version: '0.0.0',
      description: '替身',
      intercept: (context) => decide(context)
    }
  ])

  const pipeline = new Pipeline({
    logger: { log: (entry: never) => void logs.push(entry) } as never,
    approvals: {
      request: (input: { tool: string; reason: string; ruleId?: string; command?: string; targetPath?: string }) => {
        requests.push({
          tool: input.tool,
          reason: input.reason,
          ruleId: input.ruleId,
          command: input.command,
          targetPath: input.targetPath
        })
        return {
          approval: { id: `approval-${requests.length}`, status: approve ? 'allowed' : 'denied' },
          wait: Promise.resolve(approve)
        }
      }
    } as never,
    config: () => ({ plugins: {}, approvalTimeoutMs: 1_000 }) as never,
    host
  })

  return { pipeline, requests, logs }
}

describe('统一拦截管线', () => {
  it('执行器段的结论会与网关段合并：更严格的胜出', async () => {
    const { pipeline, requests } = harness((context) =>
      context.phase === 'settle' && context.command?.includes('git push')
        ? { decision: 'deny', reason: '命中推送规则', ruleId: 'r-push' }
        : { decision: 'allow', reason: '网关段放行' }
    )

    let ran = 0
    await expect(
      pipeline.run(bucket, async () => {
        await pipeline.authorize({ operation: 'execute', cwd: '/workspace', command: 'git push', serverId: 'shell' })
        ran += 1
      })
    ).rejects.toBeInstanceOf(PolicyError)

    expect(ran).toBe(0)
    expect(requests).toHaveLength(0)
  })

  it('两段都判 ask 时只排一次审批', async () => {
    const { pipeline, requests } = harness(() => ({ decision: 'ask', reason: '需要确认', ruleId: 'r-ask' }))

    let ran = 0
    await pipeline.run(bucket, async () => {
      await pipeline.authorize({ operation: 'execute', cwd: '/workspace', command: 'ls', serverId: 'shell' })
      ran += 1
    })

    expect(ran).toBe(1)
    expect(requests).toHaveLength(1)
  })

  it('先问后判 deny：拒绝时不再执行工具体', async () => {
    const { pipeline } = harness((context) =>
      context.phase === 'settle'
        ? { decision: 'deny', reason: '执行期发现目标越界' }
        : { decision: 'ask', reason: '网关段要求确认' }
    )

    let ran = 0
    await expect(
      pipeline.run(bucket, async () => {
        await pipeline.authorize({ operation: 'write', cwd: '/workspace', targetPath: '/etc/passwd' })
        ran += 1
      })
    ).rejects.toBeInstanceOf(PolicyError)
    expect(ran).toBe(0)
  })

  it('网关段拒绝时直接抛错，不触达上游', async () => {
    const { pipeline, requests } = harness(() => ({ decision: 'deny', reason: '这一条 MCP 被禁用' }))

    const fn = vi.fn(async () => 'never')
    await expect(pipeline.run(remoteCall, fn)).rejects.toBeInstanceOf(PolicyError)
    expect(fn).not.toHaveBeenCalled()
    expect(requests).toHaveLength(0)
  })

  it('外部上游没有第二段：网关段的 ask 当场排一次审批', async () => {
    const { pipeline, requests } = harness(() => ({ decision: 'ask', reason: '删除需要确认', ruleId: 'r-del' }))

    const result = await pipeline.run(remoteCall, async () => 'ok')
    expect(result).toBe('ok')
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ tool: 'b-files__delete_file', ruleId: 'r-del' })
  })

  it('审批被拒时抛 not-approved，且不执行', async () => {
    const { pipeline } = harness(() => ({ decision: 'ask', reason: '需要确认' }), false)
    const fn = vi.fn(async () => 'never')

    await expect(pipeline.run(remoteCall, fn)).rejects.toMatchObject({ outcome: 'not-approved' })
    expect(fn).not.toHaveBeenCalled()
  })

  it('执行器多次判定时，同档结论不重复审批', async () => {
    const { pipeline, requests } = harness(() => ({ decision: 'ask', reason: '需要确认' }))

    await pipeline.run(bucket, async () => {
      await pipeline.authorize({ operation: 'read', cwd: '/workspace', targetPath: '/workspace/a' })
      await pipeline.authorize({ operation: 'write', cwd: '/workspace', targetPath: '/workspace/b' })
    })
    expect(requests).toHaveLength(1)
  })

  it('没有会话时 authorize 自成一次判定', async () => {
    const { pipeline, requests } = harness(() => ({ decision: 'ask', reason: '需要确认' }))
    await pipeline.authorize({ operation: 'execute', cwd: '/workspace', command: 'ls', serverId: 'shell' })
    expect(requests).toHaveLength(1)
  })

  it('没有任何插件参与时直接放行', async () => {
    const pipeline = new Pipeline({
      logger: { log: vi.fn() } as never,
      approvals: { request: vi.fn() } as never,
      config: () => ({ plugins: {}, approvalTimeoutMs: 1_000 }) as never,
      host: new PluginHost([])
    })

    await expect(pipeline.run(remoteCall, async () => 'ok')).resolves.toBe('ok')
  })

  it('内置上游 pre 阶段 ask 推迟到 settle 带完整细节审批，settle 判 deny 时不盲问用户', async () => {
    const deferred = harness(() => ({ decision: 'ask', reason: '需要确认', ruleId: 'r-ask' }))
    await deferred.pipeline.run(bucket, async () => {
      await deferred.pipeline.authorize({
        operation: 'execute',
        cwd: '/workspace',
        command: 'npm test',
        serverId: 'shell'
      })
    })
    expect(deferred.requests).toHaveLength(1)
    expect(deferred.requests[0]?.command).toBe('npm test')

    const deniedAtSettle = harness((context) =>
      context.phase === 'settle' ? { decision: 'deny', reason: '执行期拒绝' } : { decision: 'ask', reason: '预检询问' }
    )
    await expect(
      deniedAtSettle.pipeline.run(bucket, async () => {
        await deniedAtSettle.pipeline.authorize({ operation: 'execute', cwd: '/workspace', command: 'rm -rf /' })
      })
    ).rejects.toBeInstanceOf(PolicyError)
    expect(deniedAtSettle.requests).toHaveLength(0)
  })

  it('同一会话并发 authorize 串行审批，且拒绝失败不会提前标记 enforced', async () => {
    let calls = 0
    const resolvers: Array<(allowed: boolean) => void> = []
    const host = new PluginHost([
      {
        name: 'test-guard',
        version: '0.0.0',
        description: '替身',
        intercept: () => ({ decision: 'ask', reason: '需要确认' })
      }
    ])
    const pipeline = new Pipeline({
      logger: { log: vi.fn() } as never,
      approvals: {
        request: () => {
          calls += 1
          const approval = { id: `a-${calls}`, status: 'pending' as string }
          const wait = new Promise<boolean>((resolve) => {
            resolvers.push((allowed) => {
              approval.status = allowed ? 'allowed' : 'denied'
              resolve(allowed)
            })
          })
          return { approval, wait }
        }
      } as never,
      config: () => ({ plugins: {}, approvalTimeoutMs: 1_000 }) as never,
      host
    })

    await pipeline.run(bucket, async () => {
      const p1 = pipeline.authorize({ operation: 'write', cwd: '/workspace', targetPath: '/workspace/a' })
      const p2 = pipeline.authorize({ operation: 'write', cwd: '/workspace', targetPath: '/workspace/b' })
      await vi.waitFor(() => expect(resolvers).toHaveLength(1))
      // 第一次拒绝：p1 抛错，enforced 不应被写成 ask，p2 必须重新请求审批
      resolvers[0]!(false)
      await expect(p1).rejects.toBeInstanceOf(PolicyError)
      await vi.waitFor(() => expect(resolvers).toHaveLength(2))
      resolvers[1]!(true)
      await expect(p2).resolves.toBeUndefined()
    })
    expect(calls).toBe(2)
  })
})
