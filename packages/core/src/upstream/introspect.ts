import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { UpstreamPrompt, UpstreamResource } from '@iss-ai/mcp-center-shared'

/**
 * 读取上游的「另外两类能力面」。
 *
 * MCP 里 resources / prompts 是可选能力，未声明时服务器会回 `-32601 Method not
 * found`。这里把这类失败当成「没有」而不是「出错」：详情页要展示的是能力清单，
 * 不是每次打开都弹一条红色异常。真正的连接故障会在 tools/list 那一步暴露。
 */
export async function readResources(
  client: Client,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<UpstreamResource[]> {
  try {
    const result = await client.listResources(undefined, { timeout: timeoutMs, signal })
    return result.resources.map((resource) => ({
      uri: resource.uri,
      name: resource.name,
      title: resource.title,
      description: resource.description,
      mimeType: resource.mimeType
    }))
  } catch {
    return []
  }
}

export async function readPrompts(client: Client, timeoutMs: number, signal?: AbortSignal): Promise<UpstreamPrompt[]> {
  try {
    const result = await client.listPrompts(undefined, { timeout: timeoutMs, signal })
    return result.prompts.map((prompt) => ({
      name: prompt.name,
      title: prompt.title,
      description: prompt.description,
      arguments: prompt.arguments?.map((argument) => ({
        name: argument.name,
        description: argument.description,
        required: argument.required
      }))
    }))
  } catch {
    return []
  }
}
