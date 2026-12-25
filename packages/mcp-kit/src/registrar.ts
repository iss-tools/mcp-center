import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { sanitizeArguments, summarizeToolResult, type Operation } from '@iss-ai/mcp-center-shared'
import type { z } from 'zod'
import type { McpDeps, McpTool } from './types.js'
import { fail } from './reply.js'

export interface ToolRegistrar {
  register(
    name: string,
    description: string,
    shape: z.ZodRawShape,
    operation: Operation,
    handler: (args: Record<string, any>) => Promise<CallToolResult>,
    outputShape?: z.ZodRawShape
  ): void
  tools(): McpTool[]
  names(): string[]
}

/**
 * 统一的工具包装：审计日志、耗时统计、异常转成工具错误都在这里，
 * 各领域模块只关心自己的参数与返回值。
 */
export function createToolRegistrar(deps: McpDeps): ToolRegistrar {
  const items: McpTool[] = []

  const register: ToolRegistrar['register'] = (name, description, shape, operation, handler, outputShape) => {
    items.push({
      name,
      description,
      shape,
      ...(outputShape ? { outputShape } : {}),
      operation,
      async handler(args) {
        const started = Date.now()
        const safeArgs = sanitizeArguments(args)
        try {
          const result = await handler(args)
          deps.log({
            level: result.isError ? 'warn' : 'info',
            tool: name,
            serverId: deps.serverId,
            operation,
            arguments: safeArgs,
            result: summarizeToolResult(result),
            message: result.isError ? '工具执行失败' : '工具执行完成',
            durationMs: Date.now() - started
          })
          return result
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          deps.log({
            level: 'error',
            tool: name,
            serverId: deps.serverId,
            operation,
            arguments: safeArgs,
            result: message,
            message,
            durationMs: Date.now() - started
          })
          return fail(`错误：${message}`)
        }
      }
    })
  }

  return {
    register,
    tools: () => [...items],
    names: () => items.map((item) => item.name)
  }
}
