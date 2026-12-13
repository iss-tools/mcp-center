import type { CallContext } from '@iss-ai/mcp-center-plugin-sdk'
import type { Decision } from '@iss-ai/mcp-center-shared'
import { readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

interface SimulateBody {
  serverId?: string
  tool?: string
  arguments?: unknown
  operation?: string
  command?: string
  targetPath?: string
  cwd?: string
}

const OPERATIONS = ['read', 'write', 'delete', 'execute'] as const

function asArguments(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

/**
 * 策略试算与命中统计。
 *
 * 试算走的是 `pipeline.explain`——和真实调用同一套插件、同一份规则、同一段判定，
 * 只是不排队审批、不执行。所以「试算说拒绝」与「真调用被拒」不会分叉。
 *
 * 统计读审计日志里带 `ruleId` 的条目：只有命中规则的调用才有 ruleId，正好是
 * 用户想看的「这条规则到底有没有用」。
 */
export function registerPolicyRoutes(router: ApiRouter): void {
  router.add('POST', '/api/policy/evaluate', async ({ req, runtime, send }) => {
    const body = await readJsonBody<SimulateBody>(req)
    const tool = (body.tool ?? '').trim()
    if (!tool) {
      send(400, { error: 'tool 必填：工具名（按源直调时是原始工具名）' })
      return
    }

    const serverId = (body.serverId ?? '').trim()
    const entry = serverId ? runtime.registry.get(serverId) : undefined
    if (serverId && !entry) {
      send(404, { error: `MCP ${serverId} 不存在` })
      return
    }

    const operation = OPERATIONS.includes(body.operation as never)
      ? (body.operation as CallContext['operation'])
      : body.command
        ? 'execute'
        : body.targetPath
          ? 'read'
          : undefined

    const call: CallContext = {
      serverId: entry?.id ?? 'manual',
      serverName: entry?.name ?? '手动输入',
      transport: entry?.transport ?? 'builtin',
      tool,
      qualifiedTool: entry ? `${entry.id}__${tool}` : tool,
      arguments: asArguments(body.arguments),
      cwd: (body.cwd ?? '').trim() || runtime.config.workspace,
      operation,
      command: body.command,
      targetPath: body.targetPath,
      phase: 'settle'
    }

    const explained = await runtime.pipeline.explain(call)
    send(200, {
      ok: true,
      target: { server: entry?.id ?? null, tool, qualified: call.qualifiedTool },
      operation: operation ?? null,
      ...explained
    })
  })

  router.add('GET', '/api/policy/stats', ({ runtime, send }) => {
    const logs = runtime.logger.recent(800)
    const rules = new Map<
      string,
      { ruleId: string; count: number; decision: Decision; lastAt: string; lastTool: string; lastServer?: string }
    >()

    for (const entry of logs) {
      // logs 是倒序（最新在前），同一条规则只记最早遇到的那次为「最近一次」。
      if (!entry.ruleId || !entry.decision) continue
      const existing = rules.get(entry.ruleId)
      if (existing) {
        existing.count += 1
        continue
      }
      rules.set(entry.ruleId, {
        ruleId: entry.ruleId,
        count: 1,
        decision: entry.decision,
        lastAt: entry.time,
        lastTool: entry.tool,
        lastServer: entry.serverId
      })
    }

    send(200, {
      window: logs.length,
      rules: [...rules.values()].sort((a, b) => b.count - a.count)
    })
  })
}
