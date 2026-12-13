import type { GuardContext } from '@iss-ai/mcp-center-plugin-sdk'
import { z } from 'zod'
import { defineTool, json, ok } from '@iss-ai/mcp-center-mcp-kit'

export const probeEchoTool = defineTool({
  name: 'probe_echo',
  description: '回显输入内容，用于检测网关链路是否连通',
  shape: { msg: z.string() },
  operation: 'read',
  async execute(args) {
    return ok(String(args.msg ?? ''))
  }
})

export const centerInfoTool = defineTool({
  name: 'center_info',
  description: '查看工作区、已注册 MCP、可用工具与入口状态',
  shape: {},
  operation: 'read',
  async execute(_args, deps) {
    // 只做展示，按结构读取；核心不 import 插件的配置类型。
    const policy = deps.pluginConfig('policy-guard') as
      | { enabled?: boolean; defaultDecision?: string; rules?: unknown[]; roots?: unknown; outsideRoots?: string }
      | undefined
    return ok(
      json({
        ...deps.describe(),
        policy: policy
          ? {
              enabled: policy.enabled,
              defaultDecision: policy.defaultDecision,
              rules: Array.isArray(policy.rules) ? policy.rules.length : 0,
              roots: policy.roots,
              outsideRoots: policy.outsideRoots
            }
          : null
      })
    )
  }
})

export const policyCheckTool = defineTool({
  name: 'policy_check',
  description: '只判断一条命令或路径会被放行、询问还是拒绝，不真正执行',
  shape: {
    command: z.string().optional().describe('要检查的命令'),
    path: z.string().optional().describe('要检查的文件路径'),
    operation: z.enum(['read', 'write', 'delete', 'execute']).optional()
  },
  operation: 'read',
  async execute(args, deps) {
    const operation = (args.operation as GuardContext['operation']) ?? (args.command ? 'execute' : 'read')
    const result = await deps.evaluate({
      operation,
      cwd: deps.workspace(),
      command: args.command,
      targetPath: args.path,
      serverId: deps.serverId,
      tool: 'policy_check'
    })
    return ok(json(result))
  }
})

/**
 * 诊断类工具：探活、查看中心状态、只看策略结论。
 *
 * 这些工具不做任何写入，但同样经过操作级判定（read），保持审计连续。
 */
export const metaTools = [probeEchoTool, centerInfoTool, policyCheckTool] as const
