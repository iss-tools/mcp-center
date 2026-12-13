import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { realPathFor } from './paths.js'
import { fail } from './reply.js'
import type { McpDeps } from './types.js'

export interface AuthorizePathOptions {
  rawPath: string
  operation: 'read' | 'write' | 'delete'
  tool: string
  /** 拒绝提示里的动作词，默认「操作」（如「读取」「写入」「编辑」「删除」）。 */
  actionLabel?: string
}

export type AuthorizePathResult = { ok: true; target: string } | { ok: false; result: CallToolResult }

/**
 * 统一的路径解析、策略授权与防 TOCTOU 二次校验。
 *
 * 先按 realpath 规范化再交策略判定；审批返回后再次解析确认路径未在等待期间被符号链接替换。
 */
export async function authorizePath(deps: McpDeps, options: AuthorizePathOptions): Promise<AuthorizePathResult> {
  const workspace = deps.workspace()
  const target = realPathFor(options.rawPath, workspace)
  await deps.authorize({
    operation: options.operation,
    cwd: workspace,
    targetPath: target,
    tool: options.tool,
    serverId: deps.serverId
  })
  if (realPathFor(options.rawPath, workspace) !== target) {
    const label = options.actionLabel ?? '操作'
    return {
      ok: false,
      result: fail(`目标路径在审批期间发生变化，已拒绝${label}：${options.rawPath}`)
    }
  }
  return { ok: true, target }
}

/** 构造审计/策略判定用命令行字符串时的最小安全转义。 */
export function shellQuote(value: string): string {
  return /[\s"'$`\\]/.test(value) ? `'${value.replace(/'/g, `'\\''`)}'` : value
}
