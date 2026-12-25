import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { Operation } from '@iss-ai/mcp-center-shared'
import type { z } from 'zod'
import type { ToolRegistrar } from './registrar.js'
import { fail, json, ok } from './reply.js'
import type { GuardField, McpDeps, McpPackage } from './types.js'

/**
 * 单个工具的声明式定义。
 *
 * 工具集包只需导出纯工具定义（或工具数组），不需要接触 ToolRegistrar，
 * 既可以整包注册进中心，也可以在别处按需挑选单个工具函数复用或直接单测。
 */
export interface McpToolDefinition<TShape extends z.ZodRawShape = z.ZodRawShape> {
  name: string
  description: string
  shape: TShape
  outputShape?: z.ZodRawShape
  operation: Operation
  execute(args: z.infer<z.ZodObject<TShape>>, deps: McpDeps): Promise<CallToolResult>
}

export interface McpPackageDefinition {
  id: string
  name: string
  description?: string
  guardFields?: GuardField[]
  tools: readonly McpToolDefinition<any>[]
}

/** 纯工具包的单个工具 schema（不依赖 mcp-kit / MCP SDK）。 */
export interface ToolSchemaEntry<TShape extends z.ZodRawShape = z.ZodRawShape> {
  readonly name: string
  readonly description: string
  readonly shape: TShape
  readonly outputShape?: z.ZodRawShape
  readonly operation: Operation
}

/** 纯工具包导出的 map 条目：schema + 纯执行函数（返回普通值，失败抛 Error）。 */
export interface ToolMapEntry<TArgs = any, TContext = any, TResult = unknown> {
  readonly schema: ToolSchemaEntry<any>
  readonly handler: (args: TArgs, ctx: TContext) => Promise<TResult> | TResult
}

export type BeforeExecuteResult<TContext> =
  void | { args?: Record<string, any>; ctx?: TContext } | { reject: CallToolResult }

export interface AdaptToolMapOptions<TContext> {
  id: string
  name: string
  description?: string
  guardFields?: GuardField[]
  createContext(deps: McpDeps): TContext
  /**
   * 执行前拦截钩子：统一负责策略授权、路径防漂移校验等。
   * 返回 `{ args, ctx }` 可改写传入纯函数的参数/上下文；返回 `{ reject }` 直接返回 MCP 错误结果。
   */
  beforeExecute?(
    toolName: string,
    schema: ToolSchemaEntry<any>,
    args: Record<string, any>,
    deps: McpDeps,
    ctx: TContext
  ): Promise<BeforeExecuteResult<TContext>>
  /** 自定义普通返回值到 CallToolResult 的映射；默认 string 走 ok()，对象走 ok(json())。 */
  formatResult?(result: unknown, deps?: McpDeps): CallToolResult
}

/** 声明单个 MCP 工具，保留 zod shape 到 execute(args) 的类型推导。 */
export function defineTool<TShape extends z.ZodRawShape>(
  definition: McpToolDefinition<TShape>
): McpToolDefinition<TShape> {
  return definition
}

/** 把一组声明式工具批量注册到 ToolRegistrar。 */
export function registerTools(registrar: ToolRegistrar, deps: McpDeps, tools: readonly McpToolDefinition<any>[]): void {
  for (const tool of tools) {
    registrar.register(
      tool.name,
      tool.description,
      tool.shape,
      tool.operation,
      (args) => tool.execute(args as never, deps),
      tool.outputShape
    )
  }
}

/**
 * 把一组声明式工具封装为标准 McpPackage。
 *
 * 元信息（尤其是 guardFields）与工具列表紧邻声明，而注册包装逻辑统一收敛在 mcp-kit 内。
 */
export function defineMcpPackage(definition: McpPackageDefinition): McpPackage {
  const tools = [...definition.tools]
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    guardFields: definition.guardFields,
    tools,
    register(registrar, deps) {
      registerTools(registrar, deps, tools)
    }
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function defaultFormatResult(result: unknown): CallToolResult {
  if (typeof result === 'string') return ok(result)
  if (result === undefined || result === null) return ok('')
  if (isPlainRecord(result)) {
    return { ...ok(json(result)), structuredContent: result }
  }
  return ok(json(result))
}

/**
 * 将「零 mcp-kit 依赖」的纯工具 map 适配为标准 McpPackage。
 *
 * 统一接管：上下文构造 → 前置策略授权/校验 → 调用纯函数 → 普通返回值转 MCP CallToolResult → 异常转 fail。
 */
export function adaptToolMap<TContext>(
  toolMap: Record<string, ToolMapEntry<any, TContext, any>>,
  options: AdaptToolMapOptions<TContext>
): McpPackage {
  const format = options.formatResult ?? defaultFormatResult
  const tools: McpToolDefinition<any>[] = Object.values(toolMap).map((entry) =>
    defineTool({
      name: entry.schema.name,
      description: entry.schema.description,
      shape: entry.schema.shape,
      ...(entry.schema.outputShape ? { outputShape: entry.schema.outputShape } : {}),
      operation: entry.schema.operation,
      async execute(rawArgs, deps) {
        let ctx = options.createContext(deps)
        let args = rawArgs as Record<string, any>
        if (options.beforeExecute) {
          const hookResult = await options.beforeExecute(entry.schema.name, entry.schema, args, deps, ctx)
          if (hookResult && 'reject' in hookResult) return hookResult.reject
          if (hookResult?.args) args = hookResult.args
          if (hookResult?.ctx !== undefined) ctx = hookResult.ctx
        }
        try {
          const value = await entry.handler(args, ctx)
          return format(value, deps)
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error))
        }
      }
    })
  )

  return defineMcpPackage({
    id: options.id,
    name: options.name,
    description: options.description,
    guardFields: options.guardFields,
    tools
  })
}
