import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { GuardContext, GuardResult } from '@iss-ai/mcp-center-plugin-sdk'
import type { Operation, ShellJob } from '@iss-ai/mcp-center-shared'
import type { z } from 'zod'
import type { ToolRegistrar } from './registrar.js'

/** 审计日志的最小字段集合，核心的 AuditLogger 结构上兼容它。 */
export interface McpLogInput {
  level: 'info' | 'warn' | 'error' | 'audit'
  tool: string
  operation: Operation
  serverId?: string
  arguments?: Record<string, unknown>
  result?: string
  message: string
  durationMs?: number
}

/** 单条 Shell 命令执行记录，按日期持久化到 `~/.mcp-center/commands/YYYY-MM-DD.json`。 */
export interface CommandRecord {
  id: string
  time: string
  updatedAt: string
  command: string
  cwd: string
  mode: 'foreground' | 'background'
  status: 'running' | 'done' | 'failed' | 'timeout'
  exitCode?: number | null
  durationMs?: number
  pid?: number
  outputPreview?: string
  truncated?: boolean
}

/** 临时文件登记结果，供工具返回值附带外部下载链接。 */
export interface TempFileHandleResult {
  fileId: string
  bucket: 'uploads' | 'artifacts'
  originalName: string
  mimeType: string
  size: number
  downloadUrl: string
  expiresAt: string
}

/** 注入到内置工具集的最小临时文件接口（mcp-kit 不依赖 core 实现）。 */
export interface TempFileService {
  readonly enabled: boolean
  saveArtifact(input: {
    data: Buffer
    filename?: string
    mimeType?: string
    ttlMs?: number
    source?: string
  }): TempFileHandleResult
  registerExistingFile(
    filePath: string,
    opts?: {
      bucket?: 'uploads' | 'artifacts'
      originalName?: string
      mimeType?: string
      ttlMs?: number
      source?: string
    }
  ): TempFileHandleResult
}

/**
 * 工具集与中心之间的唯一接口。
 *
 * 工具集不 import 核心：工作区、超时、后台任务、策略判定、审计都由中心注入，
 * 这样它既能作为内置上游运行，也能单独做单测。
 */
export interface McpDeps {
  /** 注册项 id，写进审计日志（默认 `local`）。 */
  serverId: string
  workspace(): string
  shellTimeoutMs(): number
  maxOutputChars(): number
  /** 当前内置 MCP 合并后的环境变量（条目 env 覆盖进程 env，支持 ${VAR} 展开）。 */
  env?(): NodeJS.ProcessEnv
  /** 中心持有的后台任务表，跨工具共享。 */
  jobs: Map<string, ShellJob>
  /** 操作级判定：deny / 未审批会抛错，工具拿到 resolve 才能继续。 */
  authorize(context: GuardContext): Promise<void>
  /** 只看结论、不触发审批。 */
  evaluate(context: GuardContext): Promise<GuardResult>
  pluginConfig(name: string): unknown
  /** 供 center_info 展示当前中心状态。 */
  describe(): Record<string, unknown>
  log(entry: McpLogInput): void
  /** 可选：持久化命令执行记录（按日期落盘为 JSON）。 */
  recordCommand?(record: CommandRecord): void
  /** 可选：统一临时文件存储，供生成文件类工具注册签名下载链接。 */
  tempFiles?: TempFileService
}

export interface McpTool {
  name: string
  description: string
  /** 参数用 zod 声明；网关暴露时转成 JSON Schema。 */
  shape: z.ZodRawShape
  /** 可选返回值结构（zod raw shape）；声明后对外暴露 MCP outputSchema 并附带 structuredContent。 */
  outputShape?: z.ZodRawShape
  operation: Operation
  handler(args: Record<string, any>): Promise<CallToolResult>
}

/**
 * 内置执行器在判定上下文里能补上的字段。
 *
 * `tool` 任何来源都有，所以不在这里列。控制台据此决定某个 MCP 的规则表单
 * 出现哪几格——`files` 不上报命令行，它的组里就不该出现「命令正则」。
 */
export type GuardField = 'operation' | 'command' | 'path'

/**
 * 一个工具集包：文件、命令、git 各自一个包。
 *
 * `id` 是这个包作为「源」的身份——注册项的 id、工具名前缀、出口里引用的名字
 * 都用它，所以必须稳定。`name` 只用于展示，改它不影响任何调用方。
 */
export interface McpPackage {
  id: string
  name: string
  description?: string
  /**
   * 这个工具集在执行前能给出哪些判定字段。
   *
   * 省略等价于「只给工具名」：中心诊断这类只读工具集就是如此，它们的调用
   * 不经过操作级授权，`operation` / `command` / `path` 永远是空的。
   */
  guardFields?: GuardField[]
  /** 声明式工具列表（由 defineMcpPackage 填充，便于调用方直接按需复用单个工具）。 */
  tools?: readonly import('./define.js').McpToolDefinition<any>[]
  register(registrar: ToolRegistrar, deps: McpDeps): void
}

export interface McpProvider {
  tools: McpTool[]
  dispose(): void
}
