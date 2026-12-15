import { builtinMcps, startMcpCenter, type McpCenterInstance, type McpCenterOptions } from '@iss-ai/mcp-center'
import type {
  AuditStore,
  CenterRuntime,
  CommandStore,
  ConfigStore,
  CreateApiKeyInput,
  RuntimeEvent,
  UpdateApiKeyInput
} from '@iss-ai/mcp-center-core'
import type { CallToolResult, CommandRecord, McpPackage } from '@iss-ai/mcp-center-mcp-kit'
import { policyGuardPlugin } from '@iss-ai/mcp-center-plugin-policy-guard'
import type { CenterPlugin, GuardContext, GuardResult } from '@iss-ai/mcp-center-plugin-sdk'
import type {
  ApiKeyPublic,
  ApiKeyRecord,
  AppConfig,
  ApprovalRequest,
  CatalogTool,
  Endpoint,
  EndpointSummary,
  LogEntry,
  PluginInfo,
  ServerEntry,
  ServerState,
  StatePayload
} from '@iss-ai/mcp-center-shared'
import { createMemoryAuditStore, createMemoryCommandStore, createMemoryConfigStore } from './stores.js'

export type McpCenterFacadeOptions = Omit<
  McpCenterOptions,
  'mcps' | 'plugins' | 'configStore' | 'auditStore' | 'commandStore'
> & {
  /** 是否保留默认内置 MCP（files / shell / git），默认 true。 */
  includeBuiltinMcps?: boolean
  /** 是否保留默认插件（policy-guard），默认 true。 */
  includeDefaultPlugins?: boolean
}

export interface LocalToolCallInput {
  /** 指定目标 MCP Server ID（与 tool 组合成 server__tool）。 */
  server?: string
  /** 指定出口或分组 ID，按该出口的权限与工具过滤视图执行。 */
  endpoint?: string
  /** 工具名（裸名或限定名 server__tool）。 */
  tool: string
  /** 工具参数对象。 */
  arguments?: Record<string, unknown>
  /** 调试模式：跳过未暴露校验（仅在未传 endpoint 时生效）。 */
  debug?: boolean
}

export interface McpCenterHandle {
  /** 控制台 HTTP 地址（未开启 control 时为 undefined）。 */
  readonly url: string | undefined
  /** 底层 CenterRuntime 实例。 */
  readonly runtime: CenterRuntime
  /** 底层 startMcpCenter 返回的完整实例（含 relay / ingress / control）。 */
  readonly instance: McpCenterInstance
  /** 读取当前完整状态快照。 */
  snapshot: () => StatePayload
  /** MCP 服务注册与发现管理。 */
  readonly servers: {
    list: () => ServerEntry[]
    get: (id: string) => ServerEntry | undefined
    states: () => ServerState[]
    add: (input: Record<string, unknown>) => ServerEntry
    import: (inputs: Record<string, unknown>[]) => ServerEntry[]
    update: (id: string, patch: Record<string, unknown>) => ServerEntry
    remove: (id: string) => ServerEntry
    refresh: (id: string) => Promise<void>
  }
  /** 出口与分组管理。 */
  readonly endpoints: {
    list: () => Endpoint[]
    get: (id: string) => Endpoint | undefined
    summaries: () => EndpointSummary[]
    add: (input: Record<string, unknown>) => Endpoint
    update: (id: string, patch: Record<string, unknown>) => Endpoint
    rotateChannel: (id: string) => Endpoint
    remove: (id: string) => Endpoint
    tools: (endpointId: string) => CatalogTool[]
  }
  /** 工具目录与进程内直调。 */
  readonly tools: {
    list: (endpointId?: string) => CatalogTool[]
    names: (endpointId?: string) => string[]
    call: (input: LocalToolCallInput) => Promise<CallToolResult>
  }
  /** 策略试算与插件配置查询。 */
  readonly policy: {
    evaluate: (context: GuardContext) => Promise<GuardResult>
    plugins: () => PluginInfo[]
    config: <T = unknown>(pluginName: string) => T | undefined
  }
  /** 人工审批队列操作与事件订阅。 */
  readonly approvals: {
    pending: () => ApprovalRequest[]
    history: () => ApprovalRequest[]
    resolve: (id: string, decision: 'allow' | 'deny') => ApprovalRequest | null
    onRequest: (listener: (request: ApprovalRequest) => void) => () => void
    onResolved: (listener: (request: ApprovalRequest) => void) => () => void
  }
  /** Open API Key 管理。 */
  readonly apiKeys: {
    list: () => ApiKeyPublic[]
    create: (input: CreateApiKeyInput) => { key: ApiKeyPublic; token: string }
    update: (id: string, patch: UpdateApiKeyInput) => ApiKeyPublic
    remove: (id: string) => ApiKeyPublic
    verify: (token: string) => ApiKeyRecord | null
  }
  /** 审计日志与命令历史查询。 */
  readonly logs: {
    recent: (limit?: number) => LogEntry[]
    clear: () => void
    onLog: (listener: (entry: LogEntry) => void) => () => void
    commands: (options?: { date?: string; limit?: number }) => { dates: string[]; records: CommandRecord[] }
  }
  /** 运行配置管理。 */
  readonly config: {
    get: () => AppConfig
    update: (patch: Partial<AppConfig>) => AppConfig
    rotateChannel: () => { channel: string; mcpUrl: string }
  }
  /** 统一运行时事件订阅。 */
  readonly events: {
    on: (listener: (event: RuntimeEvent) => void) => () => void
  }
  /** 优雅关闭中心实例与全部传输层。 */
  close: () => Promise<void>
}

function buildHandle(instance: McpCenterInstance): McpCenterHandle {
  const { runtime } = instance

  return {
    get url() {
      return instance.control?.url
    },
    runtime,
    instance,
    snapshot: () => runtime.snapshot(),
    servers: {
      list: () => runtime.registry.list(),
      get: (id) => runtime.registry.get(id),
      states: () => runtime.discovery.states(),
      add: (input) => runtime.addServer(input),
      import: (inputs) => runtime.addServers(inputs),
      update: (id, patch) => runtime.updateServer(id, patch),
      remove: (id) => runtime.removeServer(id),
      refresh: (id) => runtime.refreshServer(id)
    },
    endpoints: {
      list: () => runtime.allEndpoints(),
      get: (id) => runtime.endpointById(id),
      summaries: () => runtime.endpointSummaries(),
      add: (input) => runtime.addEndpoint(input),
      update: (id, patch) => runtime.updateEndpoint(id, patch),
      rotateChannel: (id) => runtime.rotateEndpointChannel(id),
      remove: (id) => runtime.removeEndpoint(id),
      tools: (endpointId) => {
        const view = runtime.viewOf(endpointId)
        if (!view) throw new Error(`未找到出口：${endpointId}`)
        return runtime.gateway.listTools(view)
      }
    },
    tools: {
      list: (endpointId) => {
        if (!endpointId) return runtime.gateway.listTools()
        const view = runtime.viewOf(endpointId)
        if (!view) throw new Error(`未找到出口：${endpointId}`)
        return runtime.gateway.listTools(view)
      },
      names: (endpointId) => {
        if (!endpointId) return runtime.toolNames()
        const view = runtime.viewOf(endpointId)
        if (!view) throw new Error(`未找到出口：${endpointId}`)
        return runtime.gateway.toolNames(view)
      },
      call: async (input) => {
        const view = input.endpoint ? runtime.viewOf(input.endpoint) : undefined
        if (input.endpoint && !view) {
          throw new Error(`未找到出口：${input.endpoint}`)
        }
        const qualified = input.server && !input.tool.includes('__') ? `${input.server}__${input.tool}` : input.tool
        return runtime.gateway.callTool(qualified, input.arguments ?? {}, view, { debug: input.debug })
      }
    },
    policy: {
      evaluate: (context) => runtime.evaluate(context),
      plugins: () => runtime.plugins(),
      config: <T = unknown>(pluginName: string) => runtime.pluginConfig(pluginName) as T | undefined
    },
    approvals: {
      pending: () => runtime.approvals.pendingList(),
      history: () => runtime.approvals.historyList(),
      resolve: (id, decision) => runtime.approvals.resolve(id, decision === 'allow'),
      onRequest: (listener) => runtime.approvals.onRequest(listener),
      onResolved: (listener) => runtime.approvals.onResolved(listener)
    },
    apiKeys: {
      list: () => runtime.listApiKeys(),
      create: (input) => runtime.createApiKey(input),
      update: (id, patch) => runtime.updateApiKey(id, patch),
      remove: (id) => runtime.removeApiKey(id),
      verify: (token) => runtime.verifyApiKey(token)
    },
    logs: {
      recent: (limit) => runtime.logger.recent(limit),
      clear: () => runtime.logger.clear(),
      onLog: (listener) => runtime.logger.onLog(listener),
      commands: (options) => ({
        dates: runtime.commandHistory.dates(),
        records: runtime.commandHistory.list(options)
      })
    },
    config: {
      get: () => runtime.config,
      update: (patch) => runtime.updateConfig(patch),
      rotateChannel: () => runtime.rotateChannel()
    },
    events: {
      on: (listener) => runtime.onEvent(listener)
    },
    close: () => instance.close()
  }
}

/**
 * MCP Center 全能力扩展构建器：
 * 面向外部宿主项目，以链式扩展方式组合自定义 MCP、策略插件与持久化 Store，
 * 启动后直接返回结构化的进程内操作门面（McpCenterHandle）。
 */
export class McpCenterBuilder {
  private readonly baseOptions: McpCenterFacadeOptions
  private includeBuiltins: boolean
  private includeDefaults: boolean
  private readonly extraMcps: McpPackage[] = []
  private readonly extraPlugins: CenterPlugin[] = []
  private customConfigStore?: ConfigStore
  private customAuditStore?: AuditStore
  private customCommandStore?: CommandStore

  constructor(options: McpCenterFacadeOptions = {}) {
    this.baseOptions = { ...options }
    this.includeBuiltins = options.includeBuiltinMcps ?? true
    this.includeDefaults = options.includeDefaultPlugins ?? true
  }

  /** 注册一个自定义内置 MCP 工具集。 */
  useMcp(mcp: McpPackage): this {
    this.extraMcps.push(mcp)
    return this
  }

  /** 批量注册自定义内置 MCP 工具集。 */
  useMcps(mcps: McpPackage[]): this {
    this.extraMcps.push(...mcps)
    return this
  }

  /** 禁用默认的 files / shell / git 内置工具集，仅使用通过 useMcp 注册的工具集。 */
  withoutBuiltinMcps(): this {
    this.includeBuiltins = false
    return this
  }

  /** 注册一个自定义策略或审计插件。 */
  usePlugin(plugin: CenterPlugin): this {
    this.extraPlugins.push(plugin)
    return this
  }

  /** 批量注册自定义策略或审计插件。 */
  usePlugins(plugins: CenterPlugin[]): this {
    this.extraPlugins.push(...plugins)
    return this
  }

  /** 禁用默认的 policy-guard 插件，仅使用通过 usePlugin 注册的插件。 */
  withoutDefaultPlugins(): this {
    this.includeDefaults = false
    return this
  }

  /** 扩展配置持久化（例如数据库 / Redis / 内存）。 */
  useConfigStore(store: ConfigStore): this {
    this.customConfigStore = store
    return this
  }

  /** 扩展审计日志持久化。 */
  useAuditStore(store: AuditStore): this {
    this.customAuditStore = store
    return this
  }

  /** 扩展命令执行历史持久化。 */
  useCommandStore(store: CommandStore): this {
    this.customCommandStore = store
    return this
  }

  /** 一键切换为纯内存持久化（配置、审计日志、命令历史均不写磁盘）。 */
  useMemoryStores(initialConfig: Partial<AppConfig> | null = null): this {
    this.customConfigStore = createMemoryConfigStore(initialConfig)
    this.customAuditStore = createMemoryAuditStore()
    this.customCommandStore = createMemoryCommandStore()
    return this
  }

  /** 启动 MCP Center 并返回全能力操作门面。 */
  async start(): Promise<McpCenterHandle> {
    const { includeBuiltinMcps: _dropMcps, includeDefaultPlugins: _dropPlugins, ...startOptions } = this.baseOptions

    const mcps: McpPackage[] = [...(this.includeBuiltins ? builtinMcps : []), ...this.extraMcps]
    const plugins: CenterPlugin[] = [...(this.includeDefaults ? [policyGuardPlugin] : []), ...this.extraPlugins]

    const instance = await startMcpCenter({
      ...startOptions,
      mcps,
      plugins,
      configStore: this.customConfigStore,
      auditStore: this.customAuditStore,
      commandStore: this.customCommandStore
    })
    return buildHandle(instance)
  }
}

/** 创建 MCP Center 扩展构建器入口。 */
export function createMcpCenter(options: McpCenterFacadeOptions = {}): McpCenterBuilder {
  return new McpCenterBuilder(options)
}
