import type { GuardContext, GuardResult, PluginHost } from '@iss-ai/mcp-center-plugin-sdk'
import {
  killJobTree,
  pruneExpiredTrash,
  type GuardField,
  type McpDeps,
  type McpPackage
} from '@iss-ai/mcp-center-mcp-kit'
import {
  VERSION,
  highRiskTools,
  mcpUrlFor,
  normalizeEndpoint,
  parseRelayEndpoint,
  serverEndpoint,
  wsUrlFor,
  type AppConfig,
  type ApprovalRequest,
  type Endpoint,
  type EndpointKind,
  type EndpointSummary,
  type ExposureSummary,
  type LogEntry,
  type PluginInfo,
  type ServerEntry,
  type ShellJob,
  type StatePayload
} from '@iss-ai/mcp-center-shared'
import { ApprovalQueue } from './approvals/index.js'
import { CommandHistoryStore } from './audit/commands.js'
import { AuditLogger } from './audit/logger.js'
import { configPath, generateChannel, normalizeConfig, saveConfig, type ConfigContext } from './config/index.js'
import { Discovery } from './discovery/index.js'
import { assertSingleStdio, buildView, endpointSlug, viewTools, type ToolView } from './endpoint/index.js'
import { Gateway } from './gateway/index.js'
import { builtinDescriptors, builtinGuardFields, createBuiltinSources, type BuiltinSource } from './builtin/index.js'
import { Pipeline } from './pipeline/index.js'
import { ServerRegistry } from './registry/index.js'

export type RuntimeEvent =
  | { type: 'log'; data: LogEntry }
  | { type: 'approval'; data: ApprovalRequest }
  | { type: 'approval-resolved'; data: ApprovalRequest }
  | { type: 'config'; data: AppConfig }
  | { type: 'catalog' }
  | { type: 'status'; data?: StatePayload['status'] }

/** 入口状态；与具体隧道实现解耦，由 ingress 模块更新。 */
export interface RelayStatus {
  state: 'disconnected' | 'connecting' | 'connected' | 'error'
  relayUrl: string
  channel: string
  mcpUrl: string
  connectedAt?: string
  lastError?: string
  reconnects: number
}

export interface LocalRelayStatus {
  url: string
  port: number
  local: boolean
  running: boolean
  managed: boolean
  pid?: number
  lastError?: string
}

export interface IngressStatus {
  mode: AppConfig['ingress']['mode']
  state: 'off' | 'starting' | 'running' | 'stale' | 'error'
  publicOrigin: string
  mcpUrl: string
  managed: boolean
  startedAt?: string
  lastError?: string
  binary?: string
  version?: string
  binaryManaged?: boolean
  protocol?: 'quic' | 'http2'
  kind?: 'quick' | 'named' | 'custom'
  hostname?: string
  tunnelName?: string
  verifiedAt?: string
  verifying?: boolean
  canRenew?: boolean
  authReady?: boolean
  authLogin?: {
    state: 'idle' | 'pending' | 'done' | 'failed'
    url?: string
    startedAt?: string
    finishedAt?: string
    error?: string
  }
}

/**
 * 应用层注入的东西：core 不认识任何具体的插件或工具集包。
 *
 * 这样加一个 mcp 包或插件只需要改 `apps/server` 的装配处，
 * core 的依赖方向始终是「只依赖契约，不依赖实现」。
 */
export interface RuntimeDeps {
  /** 插件宿主：默认值、配置迁移与判定都走它。 */
  pluginHost: PluginHost
  /** 内置工具集包（files / git / shell ...），按数组顺序注册。 */
  mcps: McpPackage[]
}

/**
 * 中心运行时：唯一把注册表、发现、网关、拦截管线和入口状态缝合在一起的地方。
 *
 * 其余模块都是可单测的纯逻辑，只有这里持有跨模块状态（配置、审批队列、
 * 后台任务、入口连接状态）。
 */
export class CenterRuntime {
  readonly startedAt = new Date().toISOString()
  readonly version = VERSION
  readonly logger = new AuditLogger()
  readonly commandHistory = new CommandHistoryStore()
  readonly approvals = new ApprovalQueue()
  readonly jobs = new Map<string, ShellJob>()
  readonly registry: ServerRegistry
  readonly pipeline: Pipeline
  readonly discovery: Discovery
  readonly gateway: Gateway
  /** 内置源：每个工具集一个，各自带 serverId 与工具名。 */
  readonly builtin: BuiltinSource[]

  config: AppConfig
  relayStatus: RelayStatus
  localRelayStatus: LocalRelayStatus
  ingressStatus: IngressStatus

  private listeners = new Set<(event: RuntimeEvent) => void>()
  /** 上一次判断的暴露面状态，用来只在「变成公网可达」时告警一次。 */
  private exposureWasPublic = false

  constructor(
    config: AppConfig,
    private readonly deps: RuntimeDeps
  ) {
    this.config = config

    const endpoint = parseRelayEndpoint(config.relayUrl)
    this.relayStatus = {
      state: 'disconnected',
      relayUrl: config.relayUrl,
      channel: config.channel,
      mcpUrl: this.mcpUrl,
      reconnects: 0
    }
    this.localRelayStatus = {
      url: endpoint.origin,
      port: endpoint.port,
      local: endpoint.local,
      running: false,
      managed: false
    }
    this.ingressStatus = {
      mode: config.ingress.mode,
      state: 'off',
      publicOrigin: config.ingress.publicOrigin,
      mcpUrl: config.ingress.publicOrigin ? mcpUrlFor(config.ingress.publicOrigin, config.channel) : '',
      managed: false
    }

    this.pipeline = new Pipeline({
      logger: this.logger,
      approvals: this.approvals,
      config: () => this.config,
      host: deps.pluginHost
    })

    this.registry = new ServerRegistry(config.servers, (servers) => this.persistServers(servers))

    this.builtin = createBuiltinSources(deps.mcps, this.mcpDeps())

    this.discovery = new Discovery({
      entries: () => this.registry.list(),
      builtin: (id) => this.builtin.find((source) => source.id === id)?.provider,
      defaultTimeoutMs: () => this.config.mcpTimeoutMs,
      probeTimeoutMs: () => this.config.mcpProbeTimeoutMs,
      log: (entry) => this.logger.log(entry),
      onChange: () => this.emit({ type: 'catalog' })
    })

    this.gateway = new Gateway({
      registry: this.registry,
      discovery: this.discovery,
      pipeline: this.pipeline,
      logger: this.logger,
      workspace: () => this.config.workspace
    })

    this.logger.onLog((entry) => this.emit({ type: 'log', data: entry }))
    this.approvals.onRequest((request) => this.emit({ type: 'approval', data: request }))
    this.approvals.onResolved((request) => this.emit({ type: 'approval-resolved', data: request }))
  }

  get mcpUrl(): string {
    return mcpUrlFor(this.config.relayUrl, this.config.channel)
  }

  get relayWsUrl(): string {
    return wsUrlFor(this.config.relayUrl, this.config.channel)
  }

  get localApi(): string {
    return `http://127.0.0.1:${this.config.uiPort}`
  }

  onEvent(listener: (event: RuntimeEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(event: RuntimeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // ignore listener failures
      }
    }
  }

  /** 启动时清理过期日志/命令历史/回收站，恢复历史日志，并连上所有启用的 MCP；失败只影响单条。 */
  async start(): Promise<void> {
    this.logger.prune()
    this.logger.hydrate()
    this.commandHistory.prune()
    pruneExpiredTrash()
    await this.discovery.start()
  }

  updateConfig(patch: unknown): AppConfig {
    if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
      if ('servers' in patch) {
        throw new Error('MCP 列表请通过 /api/servers 接口修改，配置接口不接受 servers 字段')
      }
      if ('endpoints' in patch) {
        throw new Error('分组请通过 /api/endpoints 接口修改，配置接口不接受 endpoints 字段')
      }
    }
    const previous = this.config
    const next: AppConfig = {
      ...normalizeConfig(patch, previous, this.configContext()),
      updatedAt: new Date().toISOString()
    }
    this.assertUniqueEndpointChannels(next.endpoints, next.channel)
    saveConfig(next)
    this.config = next
    this.relayStatus = {
      ...this.relayStatus,
      relayUrl: next.relayUrl,
      channel: next.channel,
      mcpUrl: this.mcpUrl
    }
    this.emit({ type: 'config', data: next })
    this.emit({ type: 'status', data: this.statusSummary() })
    this.announceExposure()
    if (JSON.stringify(previous.servers) !== JSON.stringify(next.servers)) {
      // 走配置迁移（例如首次从 v2 升上来补 builtin）时才需要整体替换与重新发现。
      this.registry.replaceAll(next.servers)
      void this.discovery.sync(previous.servers)
    }
    return next
  }

  /**
   * 同步外部进程写入的新配置（例如桌面端/Web 修改了策略或 MCP 列表，CLI stdio 进程热加载），
   * 不再回写磁盘以避免多进程循环覆盖。
   */
  applyExternalConfig(next: AppConfig): void {
    const previous = this.config
    if (previous.updatedAt === next.updatedAt) return
    this.config = next
    this.relayStatus = {
      ...this.relayStatus,
      relayUrl: next.relayUrl,
      channel: next.channel,
      mcpUrl: this.mcpUrl
    }
    this.emit({ type: 'config', data: next })
    this.emit({ type: 'status', data: this.statusSummary() })
    if (JSON.stringify(previous.servers) !== JSON.stringify(next.servers)) {
      this.registry.replaceAll(next.servers)
      void this.discovery.sync(previous.servers)
    }
  }

  addServer(input: unknown): ServerEntry {
    return this.mutateRegistry(() => {
      const entry = this.registry.add(input)
      this.assertNoGroupIdCollision([entry])
      return { result: entry, changedId: entry.id }
    })
  }

  /** 批量注册（粘贴一份 mcpServers 配置）：整批成功或整批失败。 */
  addServers(inputs: unknown[]): ServerEntry[] {
    return this.mutateRegistry(() => {
      const entries = this.registry.addMany(inputs)
      this.assertNoGroupIdCollision(entries)
      return { result: entries, changedId: entries.map((entry) => entry.id).join('、') }
    })
  }

  updateServer(id: string, patch: unknown): ServerEntry {
    return this.mutateRegistry(() => {
      const entry = this.registry.update(id, patch)
      return { result: entry, changedId: entry.id }
    })
  }

  removeServer(id: string): ServerEntry {
    return this.mutateRegistry(() => {
      const entry = this.registry.remove(id)
      return { result: entry, changedId: id }
    })
  }

  async refreshServer(id: string): Promise<void> {
    await this.discovery.refresh(id)
  }

  /**
   * 当前全部出口：分组在前（保持用户创建顺序），后面是每个 MCP 自带的出口。
   *
   * 派生出口不落盘：注册一个 MCP 就自动多一个 `/mcp/<id>`，删掉它地址跟着消失，
   * 不会留下指向空气的配置；反过来删光分组也不会让任何 MCP 失去入口。
   */
  allEndpoints(): Endpoint[] {
    const groups = this.config.endpoints
    const taken = new Set(groups.map((item) => item.id))
    const derived = this.registry
      .list()
      .filter((entry) => !taken.has(entry.id))
      .map(serverEndpoint)
    return [...groups, ...derived]
  }

  /** 按 id 找出口：分组优先，其次是 MCP 自带出口。 */
  endpointById(id: string): Endpoint | undefined {
    return this.allEndpoints().find((item) => item.id === id)
  }

  /** 这个 id 是用户建的分组，还是 MCP 派生出来的出口。 */
  endpointKind(id: string): EndpointKind {
    return this.config.endpoints.some((item) => item.id === id) ? 'group' : 'mcp'
  }

  /** 出口的运行时视图：展开源、算出生效命名，目录变化时重新算。 */
  viewFor(endpoint: Endpoint): ToolView {
    return buildView(endpoint, this.discovery.catalog())
  }

  /** 按 id 取视图；不传 id 时取第一个启用的出口。找不到就返回 undefined。 */
  viewOf(id?: string): ToolView | undefined {
    const endpoint = id ? this.endpointById(id) : this.allEndpoints().find((item) => item.enabled)
    return endpoint ? this.viewFor(endpoint) : undefined
  }

  /** 启用了独立凭证的分组映射表（`channel -> endpointId`），供中继路由锁定出口。 */
  endpointAliases(): Record<string, string> {
    const aliases: Record<string, string> = {}
    for (const endpoint of this.config.endpoints) {
      if (!endpoint.enabled || !endpoint.channel) continue
      if (endpoint.channel === this.config.channel) continue
      aliases[endpoint.channel] = endpoint.id
    }
    return aliases
  }

  endpointSummaries(): EndpointSummary[] {
    const catalog = this.discovery.catalog()
    return this.allEndpoints().map((endpoint) => {
      const view = buildView(endpoint, catalog)
      return {
        kind: this.endpointKind(endpoint.id),
        id: endpoint.id,
        name: endpoint.name,
        description: endpoint.description,
        enabled: endpoint.enabled,
        sources: view.sources,
        allSources: endpoint.sources === '*',
        naming: view.naming,
        transports: endpoint.transports,
        ...(endpoint.channel ? { channel: endpoint.channel } : {}),
        toolCount: viewTools(view, catalog).length,
        path: `/mcp/${endpoint.id}`
      }
    })
  }

  private assertUniqueEndpointChannels(endpoints: Endpoint[], globalChannel = this.config.channel): void {
    const seen = new Set<string>([globalChannel])
    for (const item of endpoints) {
      if (!item.channel) continue
      if (seen.has(item.channel)) {
        throw new Error('分组凭证与全局频道或其他分组重复，请更换一个')
      }
      seen.add(item.channel)
    }
  }

  addEndpoint(input: unknown): Endpoint {
    const raw = (input && typeof input === 'object' ? { ...input } : {}) as Record<string, unknown>
    if (!raw.id) raw.id = endpointSlug(raw.name)
    if (raw.channel === 'auto') raw.channel = generateChannel()
    const endpoint = normalizeEndpoint(raw)
    if (this.config.endpoints.some((item) => item.id === endpoint.id)) {
      throw new Error(`分组 id 已存在：${endpoint.id}`)
    }
    if (this.registry.get(endpoint.id)) {
      throw new Error(`「${endpoint.id}」已经是某个 MCP 的地址，分组换一个 id`)
    }
    const next = assertSingleStdio([...this.config.endpoints, endpoint])
    this.assertUniqueEndpointChannels(next)
    this.persistEndpoints(next)
    return endpoint
  }

  updateEndpoint(id: string, patch: unknown): Endpoint {
    const previous = this.config.endpoints.find((item) => item.id === id)
    if (!previous) {
      if (this.registry.get(id)) throw new Error(`${id} 是 MCP 自带出口，不能按分组编辑`)
      throw new Error(`未找到分组：${id}`)
    }
    const raw = (patch && typeof patch === 'object' ? { ...patch } : {}) as Record<string, unknown>
    if (raw.channel === 'auto') raw.channel = generateChannel()
    // id 是地址的一部分，改它等于换一个分组，所以只接受非 id 字段的更新。
    const endpoint = normalizeEndpoint({ ...raw, id }, previous)
    const next = assertSingleStdio(this.config.endpoints.map((item) => (item.id === id ? endpoint : item)))
    this.assertUniqueEndpointChannels(next)
    this.persistEndpoints(next)
    return endpoint
  }

  /** 为分组生成或轮换专属访问凭证，旧凭证立即失效。 */
  rotateEndpointChannel(id: string): Endpoint {
    const previous = this.config.endpoints.find((item) => item.id === id)
    if (!previous) {
      if (this.registry.get(id)) throw new Error(`${id} 是 MCP 自带出口，不支持分组凭证`)
      throw new Error(`未找到分组：${id}`)
    }
    const endpoint = normalizeEndpoint({ id, channel: generateChannel() }, previous)
    const next = this.config.endpoints.map((item) => (item.id === id ? endpoint : item))
    this.assertUniqueEndpointChannels(next)
    this.persistEndpoints(next)
    this.logger.log({
      level: 'audit',
      tool: 'endpoint',
      operation: 'write',
      message: `分组 ${id} 专属凭证已轮换，旧凭证立即失效`
    })
    return endpoint
  }

  removeEndpoint(id: string): Endpoint {
    const endpoint = this.config.endpoints.find((item) => item.id === id)
    if (!endpoint) {
      if (this.registry.get(id)) throw new Error(`${id} 是 MCP 自带出口：要关掉它，请停用或删除那个 MCP`)
      throw new Error(`未找到分组：${id}`)
    }
    this.persistEndpoints(this.config.endpoints.filter((item) => item.id !== id))
    return endpoint
  }

  private persistEndpoints(endpoints: Endpoint[]): void {
    const next: AppConfig = { ...this.config, endpoints, updatedAt: new Date().toISOString() }
    saveConfig(next)
    this.config = next
    this.emit({ type: 'config', data: next })
    this.emit({ type: 'status', data: this.statusSummary() })
    this.logger.log({
      level: 'audit',
      tool: 'endpoint',
      operation: 'execute',
      message: `分组已变更：${endpoints.map((item) => item.id).join('、')}`
    })
  }

  /** 读取某个插件的配置，核心不假设字段结构。 */
  pluginConfig(name: string): unknown {
    return this.config.plugins[name]
  }

  /** 只看结论、不触发审批，供 policy_check 这类诊断工具使用。 */
  async evaluate(context: GuardContext): Promise<GuardResult> {
    return this.pipeline.evaluate(context)
  }

  /** 执行器段判定：并进当前调用的会话，与网关段合并后只审批一次。 */
  async authorize(context: GuardContext, tool?: string): Promise<void> {
    await this.pipeline.authorize(context, tool)
  }

  toolNames(): string[] {
    return this.gateway.toolNames()
  }

  setRelayStatus(patch: Partial<RelayStatus>): void {
    this.relayStatus = { ...this.relayStatus, ...patch }
    this.emit({ type: 'status', data: this.statusSummary() })
  }

  setLocalRelayStatus(patch: Partial<LocalRelayStatus>): void {
    this.localRelayStatus = { ...this.localRelayStatus, ...patch }
    this.emit({ type: 'status', data: this.statusSummary() })
  }

  setIngressStatus(patch: Partial<IngressStatus>): void {
    this.ingressStatus = { ...this.ingressStatus, ...patch }
    this.emit({ type: 'status', data: this.statusSummary() })
    this.announceExposure()
  }

  /**
   * 公网暴露面：存在公网可达入口时，把高危工具点名。
   *
   * channel 是唯一凭证，所以这里实际回答的是「这个 URL 泄露出去能干什么」。
   */
  exposure(): ExposureSummary {
    const tools = this.gateway.listTools()
    const origin = this.ingressStatus.state === 'running' ? this.ingressStatus.publicOrigin : ''
    const remoteRelay = !parseRelayEndpoint(this.config.relayUrl).local
    const isPublic = Boolean(origin) || remoteRelay
    return {
      public: isPublic,
      origin: origin || (remoteRelay ? this.config.relayUrl : ''),
      toolCount: tools.length,
      highRiskTools: isPublic ? highRiskTools(tools) : []
    }
  }

  /**
   * 换一个新 channel：旧凭证立刻失效。
   *
   * 中继按 channel 分房间，调用方必须用新 channel 重连才算真的换房，
   * 所以这里只改配置与状态，重连由入口层决定（控制台会顺手重连）。
   */
  rotateChannel(): { channel: string; mcpUrl: string } {
    const previous = this.config.channel
    const next = normalizeConfig({ channel: generateChannel() }, this.config, this.configContext())
    this.assertUniqueEndpointChannels(next.endpoints, next.channel)
    saveConfig(next)
    this.config = next
    this.relayStatus = { ...this.relayStatus, channel: next.channel, mcpUrl: this.mcpUrl }
    this.emit({ type: 'config', data: next })
    this.emit({ type: 'status', data: this.statusSummary() })
    this.logger.log({
      level: 'audit',
      tool: 'system',
      operation: 'write',
      message: `中继频道密钥已轮换：旧密钥（${previous.slice(0, 6)}…）立即失效`
    })
    return { channel: next.channel, mcpUrl: this.mcpUrl }
  }

  /**
   * 每个内置源在判定上下文里能补哪些字段，供控制台按来源裁剪策略规则表单。
   * 只读派生，不写进配置文件。
   */
  guardFields(): Record<string, GuardField[]> {
    return builtinGuardFields(this.deps.mcps)
  }

  statusSummary(tools = this.toolNames(), servers = this.discovery.states()): StatePayload['status'] {
    return {
      version: this.version,
      startedAt: this.startedAt,
      workspace: this.config.workspace,
      uiPort: this.config.uiPort,
      localApi: this.localApi,
      configPath: configPath(),
      toolCount: tools.length,
      serverCount: this.config.servers.length,
      readyServers: servers.filter((server) => server.status === 'ready').length,
      pendingApprovals: this.approvals.count(),
      relay: this.relayStatus,
      localRelay: this.localRelayStatus,
      ingress: this.ingressStatus,
      exposure: this.exposure()
    }
  }

  snapshot(): StatePayload {
    const tools = this.toolNames()
    const servers = this.discovery.states()
    return {
      config: this.config,
      status: this.statusSummary(tools, servers),
      servers,
      endpoints: this.endpointSummaries(),
      catalog: this.gateway.listTools(),
      plugins: this.plugins(),
      approvals: this.approvals.pendingList(),
      logs: this.logger.recent(200),
      tools
    }
  }

  plugins(): PluginInfo[] {
    return this.deps.pluginHost.summary(this.config.plugins)
  }

  shutdown(): void {
    for (const job of this.jobs.values()) {
      if (job.status !== 'running' || !job.pid) continue
      try {
        killJobTree(job.pid)
      } catch {
        // best effort
      }
    }
    this.jobs.clear()
    for (const source of this.builtin) source.dispose()
    void this.discovery.close()
    this.logger.flush()
    this.commandHistory.flush()
  }

  private assertNoGroupIdCollision(entries: ServerEntry[]): void {
    const groupIds = new Set(this.config.endpoints.map((item) => item.id))
    for (const entry of entries) {
      if (groupIds.has(entry.id)) {
        throw new Error(`「${entry.id}」已经是某个分组的地址，MCP 请换一个 id`)
      }
    }
  }

  private mutateRegistry<T>(mutate: () => { result: T; changedId: string }): T {
    const beforeServers = this.registry.list()
    const beforeConfig = this.config
    let outcome: { result: T; changedId: string }
    try {
      outcome = mutate()
      saveConfig(this.config)
    } catch (error) {
      this.registry.replaceAll(beforeServers)
      this.config = beforeConfig
      throw error
    }
    this.emit({ type: 'config', data: this.config })
    this.emit({ type: 'status', data: this.statusSummary() })
    void this.discovery.sync(beforeServers).catch(() => undefined)
    this.logger.log({
      level: 'info',
      tool: 'system',
      serverId: outcome.changedId,
      operation: 'write',
      message: 'MCP 列表已更新'
    })
    return outcome.result
  }

  private persistServers(servers: ServerEntry[]): void {
    this.config = { ...this.config, servers, updatedAt: new Date().toISOString() }
  }

  /**
   * 只在「本机可用 → 公网可达」这一次翻转时告警，避免入口状态抖动刷屏。
   * 告警里点名高危工具，因为这一句才是用户真正需要判断的代价。
   */
  private announceExposure(): void {
    const summary = this.exposure()
    if (summary.public === this.exposureWasPublic) return
    this.exposureWasPublic = summary.public
    if (!summary.public) return

    const high = summary.highRiskTools
    this.logger.log({
      level: 'warn',
      tool: 'system',
      operation: 'read',
      message: high.length
        ? `入口已可被本机以外访问（${summary.origin}）：${summary.toolCount} 个工具对外可达，其中高危 ${high.length} 个（${high.slice(0, 6).join('、')}${high.length > 6 ? ' 等' : ''}）。channel 是唯一凭证，泄露等同交出本机权限`
        : `入口已可被本机以外访问（${summary.origin}）：${summary.toolCount} 个工具对外可达，channel 是唯一凭证`
    })
  }

  /** 配置层需要的东西：插件宿主 + 内置源声明（决定默认注册项与 v3 迁移目标）。 */
  private configContext(): ConfigContext {
    return { host: this.deps.pluginHost, builtins: builtinDescriptors(this.deps.mcps) }
  }

  /** 内置工具集需要的依赖：判定、审批、后台任务与状态自述。 */
  private mcpDeps(): McpDeps {
    return {
      // 被 createBuiltinSources 按源 id 覆盖，这里的值只作为兜底。
      serverId: 'center',
      workspace: () => this.config.workspace,
      shellTimeoutMs: () => this.config.shellTimeoutMs,
      maxOutputChars: () => this.config.maxOutputChars,
      jobs: this.jobs,
      authorize: async (context) => {
        await this.authorize(context, context.tool ?? 'local')
      },
      evaluate: (context) => this.evaluate(context),
      pluginConfig: (name) => this.pluginConfig(name),
      log: (entry) => this.logger.log(entry),
      recordCommand: (record) => this.commandHistory.record(record),
      describe: () => ({
        workspace: this.config.workspace,
        relay: {
          state: this.relayStatus.state,
          relayUrl: this.relayStatus.relayUrl,
          ...(this.relayStatus.connectedAt ? { connectedAt: this.relayStatus.connectedAt } : {}),
          ...(this.relayStatus.lastError ? { lastError: this.relayStatus.lastError } : {}),
          reconnects: this.relayStatus.reconnects
        },
        pendingApprovals: this.approvals.count(),
        jobs: [...this.jobs.values()].map((job) => ({ id: job.id, status: job.status, command: job.command })),
        servers: this.discovery.states(),
        tools: this.toolNames()
      })
    }
  }
}
