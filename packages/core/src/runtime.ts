import fs from 'node:fs'
import path from 'node:path'
import type { GuardContext, GuardResult, PluginHost } from '@iss-ai/mcp-center-plugin-sdk'
import type { GuardField, McpDeps, McpPackage } from '@iss-ai/mcp-center-mcp-kit'
import {
  DEFAULT_TEMP_STORAGE_CONFIG,
  highRiskTools,
  mcpUrlFor,
  parseRelayEndpoint,
  toPublicApiKey,
  wsUrlFor,
  type ApiKeyPublic,
  type ApiKeyRecord,
  type AppConfig,
  type ApprovalGrantRoot,
  type ApprovalRequest,
  type Endpoint,
  type EndpointKind,
  type EndpointSummary,
  type ExposureSummary,
  type IngressStatus,
  type LocalRelayStatus,
  type LogEntry,
  type PluginInfo,
  type RelayStatus,
  type ServerEntry,
  type ShellJob,
  type StatePayload
} from '@iss-ai/mcp-center-shared'
import { VERSION } from '@iss-ai/mcp-center-shared/node'
import {
  createApiKeyRecord,
  removeApiKeyRecord,
  updateApiKeyRecord,
  verifyApiKeyToken,
  type CreateApiKeyInput,
  type UpdateApiKeyInput
} from './api-keys/index.js'
import { ApprovalQueue } from './approvals/index.js'
import { CommandHistoryStore, type CommandStore } from './audit/commands.js'
import { AuditLogger, type AuditStore } from './audit/logger.js'
import { pruneExpiredTrash } from './audit/trash.js'
import { killJobTree } from './builtin/process.js'
import {
  configPath,
  generateChannel,
  normalizeConfig,
  saveConfig,
  type ConfigContext,
  type ConfigStore
} from './config/index.js'
import { Discovery } from './discovery/index.js'
import { buildView, type ToolView } from './endpoint/index.js'
import {
  buildEndpointSummaries,
  createEndpointRecord,
  findEndpointById,
  getEndpointKind,
  listAllEndpoints,
  removeEndpointRecord,
  updateEndpointRecord
} from './endpoint/manager.js'
import { Gateway } from './gateway/index.js'
import { builtinDescriptors, builtinGuardFields, createBuiltinSources, type BuiltinSource } from './builtin/index.js'
import { Pipeline } from './pipeline/index.js'
import { ServerRegistry } from './registry/index.js'
import { TempFileStore } from './temp-files.js'
import { expandEnvPlaceholders, finishUpstreamOAuth, OAuthTokenStore, startUpstreamOAuth } from './upstream/auth.js'

export type RuntimeEvent =
  | { type: 'log'; data: LogEntry }
  | { type: 'approval'; data: ApprovalRequest }
  | { type: 'approval-resolved'; data: ApprovalRequest }
  | { type: 'config'; data: AppConfig }
  | { type: 'catalog' }
  | { type: 'status'; data?: StatePayload['status'] }

export type { IngressStatus, LocalRelayStatus, RelayStatus } from '@iss-ai/mcp-center-shared'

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
  /** 可选自定义配置持久化适配器（不传时默认写入本地 config.json）。 */
  configStore?: ConfigStore
  /** 可选自定义审计日志存储适配器（不传时默认写入本地按天 NDJSON 文件）。 */
  auditStore?: AuditStore
  /** 可选自定义命令执行历史存储适配器（不传时默认写入本地按天 JSON 文件）。 */
  commandStore?: CommandStore
  /** 可选上游 OAuth 令牌存储。 */
  oauthTokenStore?: OAuthTokenStore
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
  readonly logger: AuditStore
  readonly commandHistory: CommandStore
  readonly oauthTokens: OAuthTokenStore
  readonly tempFiles: TempFileStore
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
  /** 按会话记录通过审批弹窗临时信任的目录（进程退出或会话关闭即失效）。 */
  private sessionTrusted = new Map<string, Set<string>>()
  /** 上一次判断的暴露面状态，用来只在「变成公网可达」时告警一次。 */
  private exposureWasPublic = false

  constructor(
    config: AppConfig,
    private readonly deps: RuntimeDeps
  ) {
    this.config = config
    this.logger = deps.auditStore ?? new AuditLogger()
    this.commandHistory = deps.commandStore ?? new CommandHistoryStore()
    this.oauthTokens = deps.oauthTokenStore ?? new OAuthTokenStore()
    this.tempFiles = new TempFileStore({
      config: () => this.config.tempStorage ?? DEFAULT_TEMP_STORAGE_CONFIG,
      publicOrigin: () => this.publicOrigin,
      downloadPathPrefix: () =>
        this.ingressStatus.state === 'running' && this.ingressStatus.publicOrigin ? `/c/${this.config.channel}` : '',
      onLog: (message, level = 'info') => {
        this.logger.log({ level, tool: 'temp-files', operation: 'write', message })
      }
    })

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

    this.builtin = createBuiltinSources(deps.mcps, (serverId) => this.mcpDeps(serverId))

    this.discovery = new Discovery({
      entries: () => this.registry.list(),
      builtin: (id) => this.builtin.find((source) => source.id === id)?.provider,
      defaultTimeoutMs: () => this.config.mcpTimeoutMs,
      probeTimeoutMs: () => this.config.mcpProbeTimeoutMs,
      oauthStore: this.oauthTokens,
      oauthRedirectUrl: () => `${this.localApi}/oauth/upstream/callback`,
      log: (entry) => this.logger.log(entry),
      onChange: () => this.emit({ type: 'catalog' })
    })

    this.gateway = new Gateway({
      registry: this.registry,
      discovery: this.discovery,
      pipeline: this.pipeline,
      logger: this.logger,
      workspace: () => this.config.workspace,
      sessionTrustedRoots: (sessionId) => this.getSessionTrustedRoots(sessionId)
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

  get publicOrigin(): string {
    if (this.ingressStatus.state === 'running' && this.ingressStatus.publicOrigin) {
      return this.ingressStatus.publicOrigin
    }
    return this.localApi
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

  /** 启动时清理过期日志/命令历史/回收站/临时文件，恢复历史日志，并连上所有启用的 MCP；失败只影响单条。 */
  async start(): Promise<void> {
    this.logger.prune?.()
    this.logger.hydrate?.()
    this.commandHistory.prune?.()
    pruneExpiredTrash()
    this.tempFiles.start()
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
      if ('apiKeys' in patch) {
        throw new Error('API Key 请通过 /api/api-keys 接口修改，配置接口不接受 apiKeys 字段')
      }
    }
    const previous = this.config
    const next: AppConfig = {
      ...normalizeConfig(patch, previous, this.configContext()),
      updatedAt: new Date().toISOString()
    }
    this.persistConfig(next)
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
    if (JSON.stringify(previous.tempStorage) !== JSON.stringify(next.tempStorage)) {
      this.tempFiles.reloadConfig()
    }
    if (JSON.stringify(previous.servers) !== JSON.stringify(next.servers)) {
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
    if (JSON.stringify(previous.tempStorage) !== JSON.stringify(next.tempStorage)) {
      this.tempFiles.reloadConfig()
    }
    if (JSON.stringify(previous.servers) !== JSON.stringify(next.servers)) {
      this.registry.replaceAll(next.servers)
      void this.discovery.sync(previous.servers)
    }
  }

  addServer(input: unknown): ServerEntry {
    return this.mutateRegistry(() => {
      const entry = this.registry.add(input)
      this.assertNoGroupIdCollision([entry])
      this.unmarkRemovedBuiltins([entry.id])
      return { result: entry, changedId: entry.id }
    })
  }

  /** 批量注册（粘贴一份 mcpServers 配置）：整批成功或整批失败。 */
  addServers(inputs: unknown[]): ServerEntry[] {
    return this.mutateRegistry(() => {
      const entries = this.registry.addMany(inputs)
      this.assertNoGroupIdCollision(entries)
      this.unmarkRemovedBuiltins(entries.map((entry) => entry.id))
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
      if (entry.transport === 'builtin') {
        const nextRemoved = Array.from(new Set([...(this.config.removedBuiltins ?? []), entry.id]))
        this.config = { ...this.config, removedBuiltins: nextRemoved }
      }
      return { result: entry, changedId: id }
    })
  }

  private unmarkRemovedBuiltins(ids: string[]): void {
    if (!this.config.removedBuiltins?.length) return
    const restored = new Set(ids)
    const remaining = this.config.removedBuiltins.filter((item) => !restored.has(item))
    if (remaining.length === this.config.removedBuiltins.length) return
    const next = { ...this.config }
    if (remaining.length > 0) next.removedBuiltins = remaining
    else delete next.removedBuiltins
    this.config = next
  }

  async refreshServer(id: string): Promise<void> {
    await this.discovery.refresh(id)
  }

  /** 为上游 MCP 发起 OAuth 2.1 + PKCE 授权，返回浏览器授权地址。 */
  async startServerOAuth(id: string): Promise<{ status: 'AUTHORIZED' | 'REDIRECT'; authUrl?: string }> {
    const entry = this.registry.get(id)
    if (!entry) throw new Error(`MCP 不存在：${id}`)
    if (entry.transport !== 'http' && entry.transport !== 'sse') {
      throw new Error('仅 http / sse 上游支持 OAuth 授权')
    }
    const redirectUrl =
      entry.auth?.type === 'oauth' && entry.auth.redirectUrl
        ? entry.auth.redirectUrl
        : `${this.localApi}/oauth/upstream/callback`
    const result = await startUpstreamOAuth(entry, redirectUrl, this.oauthTokens)
    if (result.status === 'AUTHORIZED') {
      void this.discovery.refresh(id).catch(() => undefined)
    }
    return result
  }

  /** 处理上游 OAuth 回调：根据 state 找回对应 MCP，完成 PKCE 令牌交换并重连发现。 */
  async completeServerOAuth(state: string, code: string): Promise<{ serverId: string }> {
    const serverId = this.oauthTokens.findServerByState(state)
    if (!serverId) throw new Error('无效或已过期的 OAuth state')
    const entry = this.registry.get(serverId)
    if (!entry) throw new Error(`MCP 不存在：${serverId}`)
    const redirectUrl =
      entry.auth?.type === 'oauth' && entry.auth.redirectUrl
        ? entry.auth.redirectUrl
        : `${this.localApi}/oauth/upstream/callback`
    await finishUpstreamOAuth(entry, code, redirectUrl, this.oauthTokens)
    this.logger.log({
      level: 'audit',
      tool: 'oauth',
      serverId,
      operation: 'write',
      message: `上游 MCP ${serverId} OAuth 授权完成`
    })
    void this.discovery.refresh(serverId).catch(() => undefined)
    return { serverId }
  }

  /** 清除上游 MCP 保存的 OAuth 令牌与注册信息，并断开当前连接。 */
  async revokeServerOAuth(id: string): Promise<void> {
    this.oauthTokens.delete(id)
    await this.discovery.invalidate(id)
    this.logger.log({
      level: 'audit',
      tool: 'oauth',
      serverId: id,
      operation: 'write',
      message: `已撤销上游 MCP ${id} 的 OAuth 授权`
    })
    void this.discovery.refresh(id).catch(() => undefined)
  }

  /**
   * 当前全部出口：分组在前（保持用户创建顺序），后面是每个 MCP 自带的出口。
   *
   * 派生出口不落盘：注册一个 MCP 就自动多一个 `/mcp/<id>`，删掉它地址跟着消失，
   * 不会留下指向空气的配置；反过来删光分组也不会让任何 MCP 失去入口。
   */
  allEndpoints(): Endpoint[] {
    return listAllEndpoints(this.config.endpoints, this.registry.list())
  }

  /** 按 id 找出口：分组优先，其次是 MCP 自带出口。 */
  endpointById(id: string): Endpoint | undefined {
    return findEndpointById(this.config.endpoints, this.registry.list(), id)
  }

  /** 这个 id 是用户建的分组，还是 MCP 派生出来的出口。 */
  endpointKind(id: string): EndpointKind {
    return getEndpointKind(this.config.endpoints, id)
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

  endpointSummaries(): EndpointSummary[] {
    return buildEndpointSummaries(this.config.endpoints, this.registry.list(), this.discovery.catalog())
  }

  addEndpoint(input: unknown): Endpoint {
    const { endpoint, endpoints } = createEndpointRecord(input, this.config.endpoints, (serverId) =>
      Boolean(this.registry.get(serverId))
    )
    this.persistEndpoints(endpoints)
    return endpoint
  }

  updateEndpoint(id: string, patch: unknown): Endpoint {
    const { endpoint, endpoints } = updateEndpointRecord(id, patch, this.config.endpoints, (serverId) =>
      Boolean(this.registry.get(serverId))
    )
    this.persistEndpoints(endpoints)
    return endpoint
  }

  removeEndpoint(id: string): Endpoint {
    const { endpoint, endpoints } = removeEndpointRecord(id, this.config.endpoints, (serverId) =>
      Boolean(this.registry.get(serverId))
    )
    this.persistEndpoints(endpoints)
    return endpoint
  }

  private persistEndpoints(endpoints: Endpoint[]): void {
    const next: AppConfig = { ...this.config, endpoints, updatedAt: new Date().toISOString() }
    this.persistConfig(next)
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

  listApiKeys(): ApiKeyPublic[] {
    return this.config.apiKeys.map(toPublicApiKey)
  }

  createApiKey(input: CreateApiKeyInput): { key: ApiKeyPublic; token: string } {
    const { key, token, apiKeys } = createApiKeyRecord(input, this.config.apiKeys)
    this.persistApiKeys(apiKeys, `创建 API Key：${key.name}（${key.prefix}…）`)
    return { key, token }
  }

  updateApiKey(id: string, patch: UpdateApiKeyInput): ApiKeyPublic {
    const { key, apiKeys } = updateApiKeyRecord(id, patch, this.config.apiKeys)
    this.persistApiKeys(apiKeys, `更新 API Key：${key.name}（${key.prefix}…）`)
    return key
  }

  removeApiKey(id: string): ApiKeyPublic {
    const { key, apiKeys } = removeApiKeyRecord(id, this.config.apiKeys)
    this.persistApiKeys(apiKeys, `吊销 API Key：${key.name}（${key.prefix}…）`)
    return key
  }

  verifyApiKey(token: string): ApiKeyRecord | null {
    const matched = verifyApiKeyToken(token, this.config.apiKeys)
    if (!matched) return null
    matched.lastUsedAt = new Date().toISOString()
    return matched
  }

  private persistApiKeys(apiKeys: ApiKeyRecord[], message: string): void {
    const next: AppConfig = { ...this.config, apiKeys, updatedAt: new Date().toISOString() }
    this.persistConfig(next)
    this.config = next
    this.emit({ type: 'config', data: next })
    this.logger.log({ level: 'audit', tool: 'api-key', operation: 'write', message })
  }

  /** 读取某个插件的配置，核心不假设字段结构。 */
  pluginConfig(name: string): unknown {
    return this.config.plugins[name]
  }

  /** 查询某个会话内通过审批临时信任的目录列表（按 sessionId 严格隔离）。 */
  getSessionTrustedRoots(sessionId?: string): string[] {
    const key = sessionId?.trim() || '__default__'
    const bucket = this.sessionTrusted.get(key)
    return bucket ? [...bucket] : []
  }

  /** 为当前会话添加临时信任目录。 */
  trustRootForSession(sessionId: string | undefined, dirPath: string): string {
    const resolved = path.resolve(dirPath)
    const key = sessionId?.trim() || '__default__'
    let bucket = this.sessionTrusted.get(key)
    if (!bucket) {
      bucket = new Set()
      this.sessionTrusted.set(key, bucket)
    }
    bucket.add(resolved)
    return resolved
  }

  /** 会话结束时回收该会话的临时信任目录。 */
  clearSessionTrustedRoots(sessionId: string): void {
    this.sessionTrusted.delete(sessionId)
  }

  /** 将目录永久加入 policy-guard 的授权目录列表（已存在 ro 项时原地升级为 rw）。 */
  trustRootPermanently(dirPath: string): string {
    const resolved = path.resolve(dirPath)
    const current = (this.config.plugins['policy-guard'] ?? {}) as { roots?: { path: string; mode: 'rw' | 'ro' }[] }
    const existing = Array.isArray(current.roots) ? current.roots : []
    const matchedIndex = existing.findIndex((item) => path.resolve(item.path) === resolved)
    if (matchedIndex === -1) {
      this.updateConfig({
        plugins: {
          'policy-guard': {
            roots: [...existing, { path: resolved, mode: 'rw' }]
          }
        }
      })
    } else if (existing[matchedIndex].mode !== 'rw') {
      const upgraded = existing.map((item, idx) => (idx === matchedIndex ? { ...item, mode: 'rw' as const } : item))
      this.updateConfig({
        plugins: {
          'policy-guard': {
            roots: upgraded
          }
        }
      })
    }
    return resolved
  }

  /** 处理审批决议；允许时可顺带将目标目录加入「本会话信任」或「永久授权目录」。 */
  resolveApproval(id: string, allowed: boolean, grantRoot?: ApprovalGrantRoot): ApprovalRequest | null {
    const pending = this.approvals.get(id)
    if (allowed && grantRoot && pending) {
      const raw = grantRoot.path?.trim() || pending.targetPath || pending.cwd
      if (raw) {
        let dir = path.resolve(raw)
        try {
          if (fs.existsSync(dir)) {
            if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir)
          } else if (!grantRoot.path && pending.targetPath) {
            dir = path.dirname(dir)
          }
        } catch {
          if (!grantRoot.path && pending.targetPath) dir = path.dirname(dir)
        }
        if (grantRoot.scope === 'session') {
          const trusted = this.trustRootForSession(pending.sessionId, dir)
          this.logger.log({
            level: 'audit',
            tool: 'policy-guard',
            operation: 'write',
            target: trusted,
            message: `已将目录加入本会话临时信任：${trusted}`
          })
        } else if (grantRoot.scope === 'permanent') {
          const trusted = this.trustRootPermanently(dir)
          this.logger.log({
            level: 'audit',
            tool: 'policy-guard',
            operation: 'write',
            target: trusted,
            message: `已将目录永久加入授权列表：${trusted}`
          })
        }
      }
    }
    return this.approvals.resolve(id, allowed)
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
    this.persistConfig(next)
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
      configPath: this.deps.configStore?.location ?? configPath(),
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
    this.tempFiles.stop()
    for (const source of this.builtin) source.dispose()
    void this.discovery.close()
    this.logger.flush?.()
    this.commandHistory.flush?.()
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
      this.persistConfig(this.config)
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

  private persistConfig(next: AppConfig): void {
    if (this.deps.configStore) {
      void Promise.resolve(this.deps.configStore.save(next)).catch((error) => {
        this.logger.log({
          level: 'error',
          tool: 'system',
          operation: 'write',
          message: `配置持久化失败：${error instanceof Error ? error.message : String(error)}`
        })
      })
      return
    }
    saveConfig(next)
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

  /** 配置层需要的东西：插件宿主 + 内置源声明（决定默认注册项）。 */
  private configContext(): ConfigContext {
    return { host: this.deps.pluginHost, builtins: builtinDescriptors(this.deps.mcps) }
  }

  /** 内置工具集需要的依赖：判定、审批、后台任务与状态自述。 */
  private mcpDeps(serverId = 'center'): McpDeps {
    return {
      serverId,
      workspace: () => this.pipeline.currentCwd() ?? this.config.workspace,
      shellTimeoutMs: () => this.config.shellTimeoutMs,
      maxOutputChars: () => this.config.maxOutputChars,
      env: () => {
        const configured = this.registry.get(serverId)?.env
        if (!configured || Object.keys(configured).length === 0) return process.env
        const resolved: NodeJS.ProcessEnv = { ...process.env }
        for (const [key, value] of Object.entries(configured)) {
          resolved[key] = expandEnvPlaceholders(value, process.env)
        }
        return resolved
      },
      jobs: this.jobs,
      authorize: async (context) => {
        await this.authorize(context, context.tool ?? 'local')
      },
      evaluate: (context) => this.evaluate(context),
      pluginConfig: (name) => this.pluginConfig(name),
      log: (entry) => this.logger.log(entry),
      recordCommand: (record) => this.commandHistory.record(record),
      tempFiles: this.tempFiles,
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
