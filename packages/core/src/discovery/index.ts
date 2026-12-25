import {
  matchesToolPattern,
  qualifyTool,
  type CatalogTool,
  type ServerEntry,
  type ServerState,
  type UpstreamPrompt,
  type UpstreamResource
} from '@iss-ai/mcp-center-shared'
import type { LogInput } from '../audit/logger.js'
import { DEFAULT_TIMEOUT_MS } from '../registry/normalize.js'
import {
  createUpstream,
  isUnauthorizedError,
  type Upstream,
  type UpstreamDeps,
  type UpstreamTool
} from '../upstream/index.js'

export interface DiscoveryDeps extends UpstreamDeps {
  /** 每次现取注册项，避免发现模块持有过期的配置快照。 */
  entries(): ServerEntry[]
  /** 后台探测（resources / prompts）的超时上限（ms），默认 10s。 */
  probeTimeoutMs?: () => number
  onChange(): void
  log(entry: LogInput): void
}

/** 上游工具是否被注册项的工具过滤规则接受（deny 优先于 allow）。 */
export function toolAllowed(entry: ServerEntry, tool: string): boolean {
  const deny = entry.tools?.deny ?? []
  if (deny.some((pattern) => matchesToolPattern(pattern, tool))) return false
  const allow = entry.tools?.allow ?? []
  if (allow.length > 0 && !allow.some((pattern) => matchesToolPattern(pattern, tool))) return false
  return true
}

/**
 * 能力发现：把注册项变成「活的上游」和「工具目录」。
 *
 * 注册表只描述「注册了什么」，这里负责连接、列工具、缓存目录和记录运行态。
 * 上游不可用不会阻塞其他上游：每条失败只落到自己的 state 与审计日志上。
 */
export class Discovery {
  private readonly upstreams = new Map<string, Upstream>()
  private readonly tools = new Map<string, UpstreamTool[]>()
  /** 只读能力面：控制台详情展示用，不参与网关暴露与工具命名。 */
  private readonly resources = new Map<string, UpstreamResource[]>()
  private readonly prompts = new Map<string, UpstreamPrompt[]>()
  private readonly stateMap = new Map<string, ServerState>()
  private readonly refreshing = new Map<string, Promise<ServerState>>()
  /** 正在按需建立连接的上游：并发调用共用同一次建连。 */
  private readonly connecting = new Map<string, Promise<Upstream>>()
  /** 每条上游的代数：forget / dropUpstream 递增，防止旧建连结果覆盖或复活已删除条目。 */
  private readonly generations = new Map<string, number>()
  /** 正在重拉清单的上游：上游连续上报时不叠加重拉。 */
  private readonly reloading = new Set<string>()
  private toolsVersion = 0
  private catalogCache: { version: number; entries: ServerEntry[]; items: CatalogTool[] } | null = null

  constructor(private readonly deps: DiscoveryDeps) {}

  state(id: string): ServerState | undefined {
    return this.stateMap.get(id)
  }

  states(): ServerState[] {
    return this.deps.entries().map((entry) => this.stateOrIdle(entry))
  }

  catalog(): CatalogTool[] {
    const entries = this.deps.entries()
    if (this.isCatalogCacheFresh(entries)) {
      return this.catalogCache!.items
    }
    const items: CatalogTool[] = []
    for (const entry of entries) {
      if (!entry.enabled || !entry.expose) continue
      for (const tool of this.tools.get(entry.id) ?? []) {
        if (!toolAllowed(entry, tool.name)) continue
        items.push({
          serverId: entry.id,
          serverName: entry.name,
          tool: tool.name,
          qualified: qualifyTool(entry.id, tool.name),
          description: tool.description ?? '',
          inputSchema: tool.inputSchema,
          ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
          annotations: tool.annotations,
          tags: entry.tags
        })
      }
    }
    this.catalogCache = { version: this.toolsVersion, entries: entries.slice(), items }
    return items
  }

  private isCatalogCacheFresh(entries: ServerEntry[]): boolean {
    const cached = this.catalogCache
    if (!cached || cached.version !== this.toolsVersion) return false
    if (cached.entries.length !== entries.length) return false
    for (let i = 0; i < entries.length; i += 1) {
      if (cached.entries[i] !== entries[i]) return false
    }
    return true
  }

  private setTools(id: string, tools: UpstreamTool[]): void {
    this.tools.set(id, tools)
    this.toolsVersion += 1
  }

  private deleteTools(id: string): void {
    if (this.tools.delete(id)) this.toolsVersion += 1
  }

  toolNames(): string[] {
    return this.catalog().map((tool) => tool.qualified)
  }

  /** 已发现的完整工具清单（含参数结构），不受 expose / 工具过滤影响，供详情页展示。 */
  toolsOf(id: string): UpstreamTool[] {
    return this.tools.get(id) ?? []
  }

  resourcesOf(id: string): UpstreamResource[] {
    return this.resources.get(id) ?? []
  }

  promptsOf(id: string): UpstreamPrompt[] {
    return this.prompts.get(id) ?? []
  }

  /**
   * 顺手拉一次资源与提示词。
   *
   * 失败一律吞掉：能力面是锦上添花，没必要因为某个 MCP 没实现 `resources/list`
   * 就让整条发现流程变成 error。真正影响可用性的判断留给 tools/list。
   */
  private timeoutOf(entry: ServerEntry): number {
    return entry.timeoutMs ?? this.deps.defaultTimeoutMs?.() ?? DEFAULT_TIMEOUT_MS
  }

  private probeTimeoutOf(entry: ServerEntry): number {
    return Math.min(this.timeoutOf(entry), this.deps.probeTimeoutMs?.() ?? 10_000)
  }

  private async introspect(upstream: Upstream, entry: ServerEntry): Promise<void> {
    const timeout = this.probeTimeoutOf(entry)
    const [resources, prompts] = await Promise.all([
      upstream.listResources?.(AbortSignal.timeout(timeout)).catch(() => []) ?? [],
      upstream.listPrompts?.(AbortSignal.timeout(timeout)).catch(() => []) ?? []
    ])
    if (this.upstreams.get(entry.id) !== upstream) return
    this.resources.set(entry.id, resources)
    this.prompts.set(entry.id, prompts)
  }

  async start(): Promise<void> {
    const enabled = this.deps.entries().filter((entry) => entry.enabled)
    await Promise.all(enabled.map((entry) => this.refresh(entry.id).catch(() => undefined)))
  }

  /** 并发刷新去重：同一上游同一时刻只连一次。 */
  refresh(id: string): Promise<ServerState> {
    const running = this.refreshing.get(id)
    if (running) return running
    const task = this.refreshOnce(id).finally(() => this.refreshing.delete(id))
    this.refreshing.set(id, task)
    return task
  }

  /** 配置变化后同步：仅连接字段变化才重连，纯元数据编辑只刷新目录缓存与通知。 */
  async sync(previous: ServerEntry[]): Promise<void> {
    const current = this.deps.entries()
    const currentIds = new Set(current.map((entry) => entry.id))

    for (const old of previous) {
      if (!currentIds.has(old.id)) await this.forget(old.id)
    }

    const tasks: Promise<unknown>[] = []
    for (const entry of current) {
      const before = previous.find((item) => item.id === entry.id)
      if (!entry.enabled) {
        tasks.push(this.forget(entry.id))
        continue
      }
      if (!before || this.connectionSignature(before) !== this.connectionSignature(entry)) {
        tasks.push(this.refresh(entry.id).catch(() => undefined))
      }
    }
    await Promise.all(tasks)
    this.deps.onChange()
  }

  /** 取一条已经连上的上游；没有就按需连接并顺手刷新目录（同 id 并发去重）。 */
  async upstreamFor(entry: ServerEntry): Promise<Upstream> {
    const existing = this.upstreams.get(entry.id)
    if (existing) return existing

    const inFlight = this.connecting.get(entry.id)
    if (inFlight) return inFlight

    const gen = this.generationOf(entry.id)
    const task = (async () => {
      const upstream = createUpstream(entry, {
        builtin: this.deps.builtin,
        defaultTimeoutMs: this.deps.defaultTimeoutMs,
        oauthStore: this.deps.oauthStore,
        oauthRedirectUrl: this.deps.oauthRedirectUrl
      })
      try {
        this.watchToolsChanged(upstream)
        const tools = await upstream.listTools(AbortSignal.timeout(this.timeoutOf(entry)))
        const latest = this.deps.entries().find((item) => item.id === entry.id)
        if (this.generationOf(entry.id) !== gen || !latest || !latest.enabled) {
          await upstream.close().catch(() => undefined)
          throw new Error(`MCP ${entry.id} 在连接期间已被停用或移除`)
        }
        this.upstreams.set(entry.id, upstream)
        this.setTools(entry.id, tools)
        await this.introspect(upstream, entry)
        if (this.generationOf(entry.id) !== gen || this.upstreams.get(entry.id) !== upstream) {
          await upstream.close().catch(() => undefined)
          throw new Error(`MCP ${entry.id} 在连接期间已被停用或移除`)
        }
        this.setState(entry.id, {
          status: 'ready',
          toolCount: tools.length,
          lastConnectedAt: new Date().toISOString(),
          lastError: undefined,
          authUrl: undefined
        })
        this.deps.onChange()
        return upstream
      } catch (error) {
        await upstream.close().catch(() => undefined)
        if (this.upstreams.get(entry.id) === upstream) {
          this.upstreams.delete(entry.id)
        }
        if (this.generationOf(entry.id) === gen) {
          const authRequired = isUnauthorizedError(error)
          const authUrl = authRequired ? this.deps.oauthStore?.get(entry.id)?.lastAuthUrl : undefined
          this.setState(entry.id, {
            status: authRequired ? 'auth_required' : 'error',
            toolCount: 0,
            lastError: authRequired
              ? '需要完成 OAuth 授权后才能连接'
              : error instanceof Error
                ? error.message
                : String(error),
            authUrl,
            lastRefreshAt: new Date().toISOString()
          })
          this.deps.onChange()
        }
        throw error
      }
    })().finally(() => {
      if (this.connecting.get(entry.id) === task) {
        this.connecting.delete(entry.id)
      }
    })

    this.connecting.set(entry.id, task)
    return task
  }

  /**
   * 丢掉一条已建立的连接，但保留工具目录：传输层出错时调用，
   * 下一次 `upstreamFor()` 会重建连接，目录不会先消失再出现。
   */
  async invalidate(id: string): Promise<void> {
    await this.dropUpstream(id)
  }

  /** 上游主动上报清单变化：在同一条连接上重新拉取，不重连（stdio 重连会丢掉进程内状态）。 */
  private watchToolsChanged(upstream: Upstream): void {
    upstream.onToolsChanged?.(() => {
      if (this.upstreams.get(upstream.id) !== upstream) return
      if (this.reloading.has(upstream.id)) return
      this.reloading.add(upstream.id)
      void this.reloadTools(upstream)
        .catch(() => undefined)
        .finally(() => this.reloading.delete(upstream.id))
    })
  }

  private async reloadTools(upstream: Upstream): Promise<void> {
    const entry = this.deps.entries().find((item) => item.id === upstream.id)
    if (!entry) return
    try {
      const tools = await upstream.listTools(AbortSignal.timeout(this.timeoutOf(entry)))
      if (this.upstreams.get(upstream.id) !== upstream) return
      this.setTools(upstream.id, tools)
      await this.introspect(upstream, entry)
      this.setState(upstream.id, {
        status: 'ready',
        toolCount: tools.length,
        lastError: undefined,
        lastRefreshAt: new Date().toISOString()
      })
      this.deps.log({
        level: 'info',
        tool: 'system',
        serverId: upstream.id,
        operation: 'read',
        message: `MCP ${upstream.id} 工具清单更新：${tools.length} 个`
      })
      this.deps.onChange()
    } catch (error) {
      this.setState(upstream.id, {
        status: 'error',
        lastError: error instanceof Error ? error.message : String(error),
        lastRefreshAt: new Date().toISOString()
      })
      this.deps.onChange()
    }
  }

  async close(): Promise<void> {
    const ids = new Set([...this.upstreams.keys(), ...this.connecting.keys()])
    await Promise.all([...ids].map((id) => this.forget(id)))
  }

  private async refreshOnce(id: string): Promise<ServerState> {
    const entry = this.deps.entries().find((item) => item.id === id)
    if (!entry) {
      await this.forget(id)
      throw new Error(`MCP 不存在：${id}`)
    }

    await this.dropUpstream(id)
    this.deleteTools(id)
    this.resources.delete(id)
    this.prompts.delete(id)

    if (!entry.enabled) {
      const state = this.setState(id, { status: 'disabled', toolCount: 0, lastError: undefined })
      this.deps.onChange()
      return state
    }

    this.setState(id, { status: 'connecting', lastError: undefined })
    this.deps.onChange()

    const gen = this.generationOf(id)
    const started = Date.now()
    let upstream: Upstream | undefined
    try {
      upstream = createUpstream(entry, {
        builtin: this.deps.builtin,
        defaultTimeoutMs: this.deps.defaultTimeoutMs,
        oauthStore: this.deps.oauthStore,
        oauthRedirectUrl: this.deps.oauthRedirectUrl
      })
      this.watchToolsChanged(upstream)
      const tools = await upstream.listTools(AbortSignal.timeout(this.timeoutOf(entry)))
      const latest = this.deps.entries().find((item) => item.id === id)
      if (this.generationOf(id) !== gen || !latest || !latest.enabled) {
        await upstream.close().catch(() => undefined)
        return this.stateOrIdle(latest ?? entry)
      }
      const latencyMs = Date.now() - started
      this.upstreams.set(id, upstream)
      this.setTools(id, tools)
      await this.introspect(upstream, entry)
      if (this.generationOf(id) !== gen || this.upstreams.get(id) !== upstream) {
        await upstream.close().catch(() => undefined)
        return this.stateOrIdle(entry)
      }
      const state = this.setState(id, {
        status: 'ready',
        toolCount: tools.length,
        lastError: undefined,
        authUrl: undefined,
        lastConnectedAt: new Date().toISOString(),
        lastRefreshAt: new Date().toISOString(),
        latencyMs
      })
      this.deps.log({
        level: 'info',
        tool: 'system',
        serverId: id,
        operation: 'read',
        message: `MCP ${id} 发现 ${tools.length} 个工具（${latencyMs}ms）`
      })
      this.deps.onChange()
      return state
    } catch (error) {
      await upstream?.close().catch(() => undefined)
      if (upstream && this.upstreams.get(id) === upstream) {
        this.upstreams.delete(id)
      }
      if (this.generationOf(id) !== gen) {
        return this.stateOrIdle(entry)
      }
      const authRequired = isUnauthorizedError(error)
      const authUrl = authRequired ? this.deps.oauthStore?.get(id)?.lastAuthUrl : undefined
      const message = authRequired
        ? '需要完成 OAuth 授权后才能连接'
        : error instanceof Error
          ? error.message
          : String(error)
      const state = this.setState(id, {
        status: authRequired ? 'auth_required' : 'error',
        toolCount: 0,
        lastError: message,
        authUrl,
        lastRefreshAt: new Date().toISOString()
      })
      this.deps.log({
        level: 'warn',
        tool: 'system',
        serverId: id,
        operation: 'read',
        message: authRequired ? `MCP ${id} 需要完成 OAuth 授权` : `MCP ${id} 发现失败：${message}`
      })
      this.deps.onChange()
      return state
    }
  }

  private async forget(id: string): Promise<void> {
    await this.dropUpstream(id)
    this.deleteTools(id)
    this.resources.delete(id)
    this.prompts.delete(id)
    this.stateMap.delete(id)
    this.deps.onChange()
  }

  private async dropUpstream(id: string): Promise<void> {
    this.nextGeneration(id)
    this.connecting.delete(id)
    const upstream = this.upstreams.get(id)
    if (!upstream) return
    this.upstreams.delete(id)
    await upstream.close().catch(() => undefined)
  }

  private generationOf(id: string): number {
    return this.generations.get(id) ?? 0
  }

  private nextGeneration(id: string): number {
    const next = this.generationOf(id) + 1
    this.generations.set(id, next)
    return next
  }

  private connectionSignature(entry: ServerEntry): string {
    return JSON.stringify({
      transport: entry.transport,
      command: entry.command,
      args: entry.args,
      env: entry.env,
      cwd: entry.cwd,
      url: entry.url,
      headers: entry.headers,
      auth: entry.auth,
      timeoutMs: entry.timeoutMs,
      enabled: entry.enabled
    })
  }

  private stateOrIdle(entry: ServerEntry): ServerState {
    const state = this.stateMap.get(entry.id)
    if (state) return state
    return {
      id: entry.id,
      status: entry.enabled ? 'idle' : 'disabled',
      toolCount: 0
    }
  }

  private setState(id: string, patch: Partial<ServerState>): ServerState {
    const next: ServerState = {
      id,
      status: 'idle',
      toolCount: 0,
      ...this.stateMap.get(id),
      ...patch
    }
    this.stateMap.set(id, next)
    return next
  }
}
