import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import { createGatewayServer } from '../mcp/gateway-server.js'

/**
 * stdio 入口：给本机 MCP 客户端（Claude Desktop、脚本）直接接入用。
 *
 * stdin/stdout 是进程独占的，所以一个进程只能承载一个出口。`endpointId` 决定这个
 * 进程对外是哪些工具；要同时提供多个 stdio 出口，用 `--endpoint=` 另起一个进程。
 * 不传时是全量——和 `--no-stdio` 之外「什么都不配」的默认行为一致。
 */
export async function connectStdio(runtime: CenterRuntime, endpointId?: string): Promise<Server> {
  const server = createGatewayServer(runtime, endpointId ? () => runtime.viewOf(endpointId) : undefined, {
    clientSource: 'local',
    sessionId: `stdio:${endpointId ?? 'all'}`
  })
  await server.connect(new StdioServerTransport())
  return server
}
