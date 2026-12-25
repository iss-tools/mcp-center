import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ToolListChangedNotificationSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ServerEntry, ServerTransport, UpstreamPrompt, UpstreamResource } from '@iss-ai/mcp-center-shared'
import { VERSION } from '@iss-ai/mcp-center-shared/node'
import { DEFAULT_TIMEOUT_MS } from '../registry/normalize.js'
import { FileOAuthClientProvider, resolveUpstreamHeaders, resolveUpstreamUrl, type OAuthTokenStore } from './auth.js'
import type { Upstream, UpstreamTool } from './index.js'
import { readPrompts, readResources } from './introspect.js'

/**
 * 远程上游：`http` 走 Streamable HTTP，`sse` 走旧版 SSE 传输。
 *
 * 两种传输共用同一套 Client 生命周期，只是底层 Transport 不同；注册项里显式
 * 选 sse，避免在 http 失败后自动降级把问题藏起来。
 */
export class HttpUpstream implements Upstream {
  readonly transport: ServerTransport
  readonly selfGuarded = false

  private session?: Client
  private connecting?: Promise<Client>
  private toolsChanged?: () => void
  private closed = false

  onToolsChanged(listener: () => void): void {
    this.toolsChanged = listener
  }

  constructor(
    private readonly entry: ServerEntry,
    private readonly defaultTimeoutMs: () => number = () => DEFAULT_TIMEOUT_MS,
    private readonly oauthStore?: OAuthTokenStore,
    private readonly oauthRedirectUrl?: () => string
  ) {
    this.transport = entry.transport
  }

  get id(): string {
    return this.entry.id
  }

  private timeoutMs(): number {
    return this.entry.timeoutMs ?? this.defaultTimeoutMs()
  }

  private async client(): Promise<Client> {
    if (this.closed) throw new Error(`MCP ${this.entry.id} 已关闭`)
    if (this.session) return this.session
    if (this.connecting) return this.connecting

    if (!this.entry.url) throw new Error(`MCP ${this.entry.id} 缺少 url`)

    this.connecting = (async () => {
      const targetUrl = resolveUpstreamUrl(this.entry)
      const headers = resolveUpstreamHeaders(this.entry)
      const redirectUrl =
        this.entry.auth?.type === 'oauth' ? (this.entry.auth.redirectUrl ?? this.oauthRedirectUrl?.()) : undefined
      const authProvider =
        this.entry.auth?.type === 'oauth' && this.oauthStore && redirectUrl
          ? new FileOAuthClientProvider({
              serverId: this.entry.id,
              serverName: this.entry.name,
              auth: this.entry.auth,
              redirectUrl,
              store: this.oauthStore
            })
          : undefined
      const options = {
        ...(headers ? { requestInit: { headers } } : {}),
        ...(authProvider ? { authProvider } : {})
      }
      const transport =
        this.entry.transport === 'sse'
          ? new SSEClientTransport(targetUrl, options)
          : new StreamableHTTPClientTransport(targetUrl, options)
      const client = new Client({ name: 'mcp-center', version: VERSION })
      client.onclose = () => {
        if (this.session === client) this.session = undefined
      }
      // MCP 自己报「工具清单变了」时通知发现层重新拉取，不用等用户手动刷新。
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        this.toolsChanged?.()
      })
      try {
        await client.connect(transport, { timeout: this.timeoutMs() })
      } catch (error) {
        await transport.close().catch(() => undefined)
        throw error
      }
      if (this.closed) {
        await client.close().catch(() => undefined)
        await transport.close().catch(() => undefined)
        throw new Error(`MCP ${this.entry.id} 已关闭`)
      }
      this.session = client
      return client
    })()

    try {
      return await this.connecting
    } catch (error) {
      this.session = undefined
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`MCP ${this.entry.id} 连接失败：${message}`, { cause: error })
    } finally {
      this.connecting = undefined
    }
  }

  async listTools(signal?: AbortSignal): Promise<UpstreamTool[]> {
    const client = await this.client()
    const result = await client.listTools(undefined, {
      timeout: this.timeoutMs(),
      signal
    })
    return result.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as unknown as Record<string, unknown>,
      ...(tool.outputSchema ? { outputSchema: tool.outputSchema as unknown as Record<string, unknown> } : {}),
      annotations: tool.annotations as unknown as Record<string, unknown> | undefined
    }))
  }

  async listResources(signal?: AbortSignal): Promise<UpstreamResource[]> {
    const client = await this.client()
    return readResources(client, this.timeoutMs(), signal)
  }

  async listPrompts(signal?: AbortSignal): Promise<UpstreamPrompt[]> {
    const client = await this.client()
    return readPrompts(client, this.timeoutMs(), signal)
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const client = await this.client()
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: this.timeoutMs()
    })
    // SDK 的返回是「普通结果 | 任务结果」联合，这里只处理普通结果面。
    return result as CallToolResult
  }

  async close(): Promise<void> {
    this.closed = true
    const session = this.session
    this.session = undefined
    const pending = this.connecting
    await session?.close().catch(() => undefined)
    if (pending) {
      await pending.then(
        (client) => client.close().catch(() => undefined),
        () => undefined
      )
    }
  }
}
