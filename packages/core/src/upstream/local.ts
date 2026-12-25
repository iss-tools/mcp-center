import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { McpProvider, McpTool } from '@iss-ai/mcp-center-mcp-kit'
import type { ServerEntry } from '@iss-ai/mcp-center-shared'
import { z } from 'zod'
import type { Upstream, UpstreamTool } from './index.js'

/**
 * 内置执行器上游：把本机工具集（files / git / shell ...）包装成与外部 MCP 相同的形状。
 *
 * 工具用 zod 声明参数，对外暴露时转成 JSON Schema，因此网关对内置与外部上游
 * 一视同仁；参数仍在这里校验，避免脏参数直接进到文件系统或子进程。
 */
export class LocalUpstream implements Upstream {
  readonly transport = 'builtin' as const
  readonly selfGuarded = true

  private readonly tools: UpstreamTool[]
  private readonly toolMap = new Map<string, { tool: McpTool; schema: z.ZodTypeAny }>()

  constructor(
    private readonly entry: ServerEntry,
    private readonly provider: McpProvider
  ) {
    this.tools = this.provider.tools.map((tool) => {
      const schema = z.object(tool.shape)
      this.toolMap.set(tool.name, { tool, schema })
      return {
        name: tool.name,
        description: tool.description,
        inputSchema: toJsonSchemaCompat(schema) as unknown as Record<string, unknown>,
        ...(tool.outputShape
          ? { outputSchema: toJsonSchemaCompat(z.object(tool.outputShape)) as unknown as Record<string, unknown> }
          : {})
      }
    })
  }

  get id(): string {
    return this.entry.id
  }

  async listTools(): Promise<UpstreamTool[]> {
    return this.tools
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const item = this.toolMap.get(name)
    if (!item) {
      return { content: [{ type: 'text', text: `内置执行器没有工具 ${name}` }], isError: true }
    }

    const parsed = item.schema.safeParse(args ?? {})
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ')
      return { content: [{ type: 'text', text: `参数不合法：${detail}` }], isError: true }
    }

    return item.tool.handler(parsed.data as Record<string, unknown>)
  }

  async close(): Promise<void> {
    // provider 由运行时持有，多个内置注册项共享同一份工具集，这里不释放。
  }
}
