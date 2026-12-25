import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ToolListChangedNotificationSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { ServerEntry, ServerTransport, UpstreamPrompt, UpstreamResource } from '@iss-ai/mcp-center-shared'
import { VERSION } from '@iss-ai/mcp-center-shared/node'
import { DEFAULT_TIMEOUT_MS } from '../registry/normalize.js'
import type { Upstream, UpstreamTool } from './index.js'
import { readPrompts, readResources } from './introspect.js'

/**
 * stdio 上游：由中心拉起一个 MCP 子进程（npx 包、本地脚本、任意 CLI）。
 *
 * 连接是按需的：第一次列工具或调用时才 spawn，失败后下次调用会重试，
 * 不会因为一个上游挂掉拖垮整个网关。
 */
export class StdioUpstream implements Upstream {
  readonly transport: ServerTransport = 'stdio'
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
    private readonly defaultTimeoutMs: () => number = () => DEFAULT_TIMEOUT_MS
  ) {}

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

    const command = this.entry.command
    if (!command) throw new Error(`MCP ${this.entry.id} 缺少 command`)

    this.connecting = (async () => {
      const transport = new StdioClientTransport({
        command,
        args: this.entry.args ?? [],
        cwd: this.entry.cwd,
        // 交由 SDK 合并安全默认环境，避免把宿主 process.env 中的敏感凭证透传给外部子进程。
        env: this.entry.env,
        stderr: 'pipe'
      })
      // 持续消费 stderr 管道，防止子进程输出超过 80KB 缓冲区后发生写入死锁。
      const stderr = transport.stderr
      if (stderr) {
        if ('resume' in stderr && typeof stderr.resume === 'function') {
          stderr.resume()
        } else {
          stderr.on('data', () => undefined)
        }
      }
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
      throw new Error(`MCP ${this.entry.id} 启动失败：${message}`, { cause: error })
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
