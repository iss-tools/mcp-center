import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { VERSION } from '@iss-ai/mcp-center-shared/node'
import type { CenterRuntime, ToolView } from '@iss-ai/mcp-center-core'

/**
 * 出口视图的来源：可以是一个算好的视图，也可以是一个 getter。
 *
 * getter 存在的理由是「`sources: '*'` 必须跟着目录变」：出口配置写的是「全部
 * MCP」，视图却是在某一刻按当时的目录展开的。会话活过一条新 MCP 的注册周期时，
 * 快照就会漏掉它——所以凡是长连接（http 会话、relay、stdio）都传 getter。
 */
export type ViewProvider = ToolView | (() => ToolView | undefined)

function resolveView(view?: ViewProvider): ToolView | undefined {
  return typeof view === 'function' ? view() : view
}

/**
 * 对外 MCP 端点：把某个出口的工具视图暴露成标准 MCP 服务。
 *
 * 用低层 `Server` 而不是 `McpServer`：上游的 `inputSchema` 是 JSON Schema，
 * 网关直接透传，不经过 zod 中转，避免二次转换改变参数约束。
 *
 * `view` 决定这个端点看到哪些工具：不传就是全量（控制台与调试用），
 * 传了就按出口投影——单源出口的工具名不带前缀，多源出口保留 `serverId__tool`。
 */
export function createGatewayServer(runtime: CenterRuntime, provider?: ViewProvider): Server {
  const initial = resolveView(provider)
  /** 每次请求都重新问一遍；getter 返回 undefined 时退回创建时的视图。 */
  const fresh = (): ToolView | undefined => resolveView(provider) ?? initial

  const view = initial
  const naming = view
    ? view.naming === 'flat'
      ? '这个出口只包含一个源，工具名不带前缀，例如 `fs_read`。'
      : '工具名带源前缀：`<serverId>__<tool>`，例如 `files__fs_read`。'
    : '工具名带源前缀：`<serverId>__<tool>`。'

  const server = new Server(
    { name: view ? `mcp-center/${view.endpoint.id}` : 'mcp-center', version: VERSION },
    {
      capabilities: { tools: { listChanged: true } },
      instructions: [
        view
          ? `你正在通过 mcp-center 的「${view.endpoint.name}」出口访问工具。`
          : '你正在通过 mcp-center 访问一组已注册的 MCP。',
        naming,
        '`center_info` 可以查看当前工作区、已注册 MCP 与可用工具。',
        '本机工具集的命令与路径会经过策略插件：常见只读命令自动放行，危险命令直接拒绝，未知命令等待用户在本地控制台审批。',
        '如果工具返回“等待人工审批”或“审批超时”，不要重复轰炸同一个调用；先换更小、更清晰的粒度，或请用户打开控制台处理。'
      ].join('\n')
    }
  )

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: runtime.gateway.listTools(fresh()).map((tool) => ({
      name: tool.qualified,
      description: tool.description,
      inputSchema: tool.inputSchema as { type: 'object' } & Record<string, unknown>,
      annotations: tool.annotations as never
    }))
  }))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const args = (request.params.arguments ?? {}) as Record<string, unknown>
    return runtime.gateway.callTool(request.params.name, args, fresh())
  })

  return server
}

/** 目录变化后通知已连接的客户端重新拉取工具列表。 */
export async function notifyToolListChanged(server: Server): Promise<void> {
  await server.sendToolListChanged().catch(() => undefined)
}
