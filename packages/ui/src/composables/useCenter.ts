import { computed, inject, ref, shallowRef, type InjectionKey } from 'vue'
import { useI18n } from '@/composables/useI18n'
import { useTheme } from '@/composables/useTheme'
import {
  createCenterApi,
  createWebSocketRealtimeClient,
  normalizeBaseUrl,
  resolveWebSocketUrl,
  type CenterApi,
  type CenterApiOptions,
  type CenterRealtimeClient,
  type CenterRealtimeEvent,
  type McpProbeInput,
  type McpProbeResult
} from '@/lib/api'
import type {
  AppConfig,
  ApprovalGrantRoot,
  ApprovalRequest,
  CommandHistoryPayload,
  EndpointToolsPayload,
  IngressStatus,
  LogEntry,
  PolicyExplain,
  PolicyStat,
  ServerEntry,
  StatePayload,
  ToolCallResponse,
  ToolTranslateInput,
  ToolTranslateResponse
} from '@/types'

export interface CenterClientOptions extends CenterApiOptions {
  /** 自定义 API 客户端实现（不传时使用内置 HTTP 实现）。 */
  api?: CenterApi
  /** 自定义实时事件客户端实现（不传时使用内置 WebSocket 实现）。 */
  realtime?: CenterRealtimeClient
  /** 自定义 WebSocket 连接地址（未传 realtime 时生效）。 */
  wsUrl?: string
  /** 是否根据后端配置自动同步主题（嵌入外部系统时默认 false，独立控制台传 true）。 */
  syncTheme?: boolean
  /** 是否根据后端配置自动同步语言（嵌入外部系统时默认 false，独立控制台传 true）。 */
  syncLocale?: boolean
}

export function createCenterClient(options: CenterClientOptions = {}) {
  const api = options.api ?? createCenterApi({ ...options, baseUrl: normalizeBaseUrl(options.baseUrl) })
  const realtime =
    options.realtime ??
    createWebSocketRealtimeClient({
      url: () => resolveWebSocketUrl(api.baseUrl, options.wsUrl, api.endpoints.ws)
    })
  const syncTheme = options.syncTheme ?? false
  const syncLocale = options.syncLocale ?? false

  const state = ref<StatePayload | null>(null)
  const servers = shallowRef<ServerEntry[]>([])
  const logs = shallowRef<LogEntry[]>([])
  const pending = shallowRef<ApprovalRequest[]>([])
  const history = shallowRef<ApprovalRequest[]>([])
  const connected = ref(false)
  const error = ref('')
  const busyCount = ref(0)
  const busy = computed(() => busyCount.value > 0)
  const toast = ref('')

  const config = computed(() => state.value?.config ?? null)
  const status = computed(() => state.value?.status ?? null)
  const plugins = computed(() => state.value?.plugins ?? [])
  const catalog = computed(() => state.value?.catalog ?? [])
  const endpoints = computed(() => state.value?.endpoints ?? [])
  const tools = computed(() => state.value?.tools ?? [])
  const pendingCount = computed(() => pending.value.length)

  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let unsubscribeRealtimeMessage: (() => void) | null = null
  let unsubscribeRealtimeStatus: (() => void) | null = null
  let started = false
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  let refreshSeq = 0
  let configSeq = 0
  let logBuffer: LogEntry[] = []
  let logFlushRaf: number | undefined
  let logFlushTimer: ReturnType<typeof setTimeout> | undefined
  const approvalListeners = new Set<(approval: ApprovalRequest) => void>()

  async function withBusy<T>(fn: () => Promise<T>): Promise<T> {
    busyCount.value += 1
    try {
      return await fn()
    } finally {
      busyCount.value = Math.max(0, busyCount.value - 1)
    }
  }

  function cancelLogFlush(): void {
    if (logFlushRaf !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(logFlushRaf)
      logFlushRaf = undefined
    }
    if (logFlushTimer !== undefined) {
      clearTimeout(logFlushTimer)
      logFlushTimer = undefined
    }
  }

  function flushLogs(): void {
    cancelLogFlush()
    if (logBuffer.length === 0) return
    const batch = logBuffer
    logBuffer = []
    logs.value = [...batch.reverse(), ...logs.value].slice(0, 300)
  }

  function enqueueLog(entry: LogEntry): void {
    logBuffer.push(entry)
    if (logFlushRaf !== undefined || logFlushTimer !== undefined) return
    if (typeof requestAnimationFrame === 'function') {
      logFlushRaf = requestAnimationFrame(() => {
        logFlushRaf = undefined
        flushLogs()
      })
    }
    logFlushTimer = setTimeout(() => {
      logFlushTimer = undefined
      flushLogs()
    }, 100)
  }

  function showToast(message: string): void {
    toast.value = message
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(() => (toast.value = ''), 2600)
  }

  function syncAppearance(cfg?: AppConfig): void {
    if (!cfg) return
    if (syncTheme) useTheme().syncFromConfig(cfg.theme)
    if (syncLocale) useI18n().syncFromConfig(cfg.locale)
  }

  function applySnapshot(data: StatePayload, keepLogs = false): void {
    state.value = data
    if (!keepLogs) {
      cancelLogFlush()
      logBuffer = []
      logs.value = data.logs
    }
    pending.value = data.approvals
    error.value = ''
    syncAppearance(data.config)
  }

  async function refresh(keepLogs = false): Promise<void> {
    const seq = ++refreshSeq
    const cfgSeqAtStart = configSeq
    try {
      const data = await api.getState()
      if (seq !== refreshSeq) return
      if (cfgSeqAtStart !== configSeq && state.value) {
        applySnapshot({ ...data, config: state.value.config }, keepLogs)
      } else {
        applySnapshot(data, keepLogs)
      }
    } catch (cause) {
      if (seq !== refreshSeq) return
      const { t } = useI18n()
      error.value = t('api.err.connectLocal', { error: cause instanceof Error ? cause.message : String(cause) })
    }
  }

  async function refreshApprovalHistory(): Promise<void> {
    try {
      const data = await api.getApprovals()
      pending.value = data.pending
      history.value = data.history
    } catch {
      // 审批历史为可选视图数据，获取失败不阻塞主流程
    }
  }

  function scheduleRefresh(): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined
      void refresh(true)
      void refreshApprovalHistory()
      void refreshServers(true)
    }, 250)
  }

  function handleRealtimeEvent(message: CenterRealtimeEvent): void {
    if (message.type === 'snapshot') {
      refreshSeq += 1
      applySnapshot(message.data)
      void refreshApprovalHistory()
      void refreshServers(true)
      return
    }
    if (message.type === 'log') {
      enqueueLog(message.data)
      return
    }
    if (message.type === 'approval') {
      const approval = message.data
      const isNew = !pending.value.some((item) => item.id === approval.id)
      if (isNew) {
        pending.value = [approval, ...pending.value]
      }
      if (state.value) state.value.status.pendingApprovals = pending.value.length
      if (isNew) {
        for (const listener of approvalListeners) {
          try {
            listener(approval)
          } catch {
            // 忽略单个监听器的异常
          }
        }
      }
      return
    }
    if (message.type === 'approval-resolved') {
      const approval = message.data
      pending.value = pending.value.filter((item) => item.id !== approval.id)
      history.value = [approval, ...history.value.filter((item) => item.id !== approval.id)].slice(0, 30)
      if (state.value) state.value.status.pendingApprovals = pending.value.length
      return
    }
    if (message.type === 'config') {
      configSeq += 1
      const nextConfig = message.data
      if (state.value) state.value = { ...state.value, config: nextConfig }
      syncAppearance(nextConfig)
      scheduleRefresh()
      return
    }
    if (message.type === 'catalog') {
      scheduleRefresh()
      return
    }
    if (message.type === 'status') {
      if (message.data && state.value) {
        state.value = { ...state.value, status: message.data }
      } else {
        scheduleRefresh()
      }
    }
  }

  async function start(): Promise<void> {
    if (started) return
    started = true
    await refresh()
    if (!started) return
    await refreshApprovalHistory()
    if (!started) return
    unsubscribeRealtimeMessage?.()
    unsubscribeRealtimeStatus?.()
    unsubscribeRealtimeMessage = realtime.onMessage(handleRealtimeEvent)
    unsubscribeRealtimeStatus = realtime.onStatusChange
      ? realtime.onStatusChange((next) => (connected.value = next))
      : null
    realtime.connect()
  }

  function stop(): void {
    started = false
    connected.value = false
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = undefined
    }
    if (toastTimer) {
      clearTimeout(toastTimer)
      toastTimer = undefined
    }
    cancelLogFlush()
    logBuffer = []
    unsubscribeRealtimeMessage?.()
    unsubscribeRealtimeMessage = null
    unsubscribeRealtimeStatus?.()
    unsubscribeRealtimeStatus = null
    realtime.disconnect()
  }

  async function saveConfig(patch: Partial<AppConfig>): Promise<boolean> {
    if (!state.value) return false
    const seq = ++configSeq
    return withBusy(async () => {
      try {
        const result = await api.saveConfig(patch)
        if (seq === configSeq && state.value) {
          state.value = { ...state.value, config: result.config }
          syncAppearance(result.config)
        }
        const { t } = useI18n()
        showToast(result.restartRequired ? t('toast.savedRestart') : t('toast.saved'))
        scheduleRefresh()
        return true
      } catch (cause) {
        const { t } = useI18n()
        showToast(cause instanceof Error ? cause.message : t('toast.saveFailed'))
        return false
      }
    })
  }

  async function resolveApproval(id: string, decision: 'allow' | 'deny', grantRoot?: ApprovalGrantRoot): Promise<void> {
    const { t } = useI18n()
    await withBusy(async () => {
      try {
        await api.resolveApproval(id, decision, grantRoot)
        pending.value = pending.value.filter((item) => item.id !== id)
        if (decision === 'allow' && grantRoot?.scope === 'session') {
          showToast(t('toast.approvalAllowedSessionRoot'))
        } else if (decision === 'allow' && grantRoot?.scope === 'permanent') {
          showToast(t('toast.approvalAllowedPermanentRoot'))
        } else {
          showToast(decision === 'allow' ? t('toast.approvalAllowed') : t('toast.approvalDenied'))
        }
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : t('toast.handleFailed'))
      }
    })
  }

  async function relayAction(action: 'connect' | 'disconnect' | 'reconnect'): Promise<void> {
    const { t } = useI18n()
    try {
      await api.relayAction(action)
      showToast(action === 'disconnect' ? t('toast.relayDisconnected') : t('toast.relayConnecting'))
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t('toast.actionFailed'))
    }
  }

  async function rotateChannel(): Promise<boolean> {
    const { t } = useI18n()
    return withBusy(async () => {
      try {
        const result = await api.rotateChannel()
        showToast(result.channel ? t('toast.channelRotated') : t('toast.rotateFailed'))
        await refresh(true)
        return Boolean(result.ok)
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : t('toast.rotateFailed'))
        return false
      }
    })
  }

  async function localRelayAction(action: 'start' | 'stop'): Promise<boolean> {
    const { t } = useI18n()
    return withBusy(async () => {
      try {
        const result = await api.localRelayAction(action)
        showToast(
          result.ok
            ? action === 'start'
              ? t('toast.localRelayStarted')
              : t('toast.localRelayStopped')
            : (result.localRelay?.lastError ?? t('toast.localRelayNotReady'))
        )
        await refresh(true)
        return result.ok
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : t('toast.actionFailed'))
        return false
      }
    })
  }

  async function startAuthLogin(): Promise<IngressStatus['authLogin']> {
    const { t } = useI18n()
    return withBusy(async () => {
      try {
        const result = await api.startAuthLogin()
        scheduleRefresh()
        return result.authLogin
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : t('toast.authStartFailed'))
        return undefined
      }
    })
  }

  async function startTunnel(hostname?: string, kind?: 'quick' | 'named'): Promise<void> {
    const { t } = useI18n()
    await withBusy(async () => {
      try {
        await api.startTunnel(hostname, kind)
        showToast(
          hostname?.trim()
            ? t('toast.tunnelStartingNamed', { hostname: hostname.trim() })
            : t('toast.tunnelStartingQuick')
        )
        scheduleRefresh()
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : t('toast.tunnelStartFailed'))
      }
    })
  }

  async function stopTunnel(): Promise<void> {
    const { t } = useI18n()
    await withBusy(async () => {
      try {
        await api.stopTunnel()
        showToast(t('toast.tunnelStopped'))
        await refresh(true)
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : t('toast.actionFailed'))
      }
    })
  }

  async function saveCustomIngress(origin: string, useAsRelay: boolean): Promise<boolean> {
    const { t } = useI18n()
    const seq = ++configSeq
    return withBusy(async () => {
      try {
        const result = await api.saveCustomIngress(origin, useAsRelay)
        if (seq === configSeq && state.value) state.value = { ...state.value, config: result.config }
        showToast(t('toast.customIngressSaved', { origin: result.origin }))
        scheduleRefresh()
        return true
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : t('toast.saveFailed'))
        return false
      }
    })
  }

  async function clearIngress(): Promise<void> {
    const { t } = useI18n()
    const seq = ++configSeq
    await withBusy(async () => {
      try {
        const result = await api.clearIngress()
        if (seq === configSeq && state.value) state.value = { ...state.value, config: result.config }
        showToast(t('toast.ingressCleared'))
        scheduleRefresh()
      } catch (cause) {
        showToast(cause instanceof Error ? cause.message : t('toast.actionFailed'))
      }
    })
  }

  async function testMcpEndpoint(input?: McpProbeInput): Promise<McpProbeResult> {
    try {
      return await api.testMcpEndpoint(input)
    } catch (cause) {
      return {
        ok: false,
        url: '',
        durationMs: 0,
        error: cause instanceof Error ? cause.message : String(cause)
      }
    }
  }

  async function clearLogs(): Promise<void> {
    const { t } = useI18n()
    try {
      await api.clearLogs()
      cancelLogFlush()
      logBuffer = []
      logs.value = []
      showToast(t('toast.logsCleared'))
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t('toast.clearFailed'))
    }
  }

  async function fetchCommands(date?: string, limit = 200): Promise<CommandHistoryPayload> {
    return api.fetchCommands(date, limit)
  }

  async function refreshServers(silent = false): Promise<void> {
    const { t } = useI18n()
    try {
      const data = await api.getServers()
      servers.value = data.servers
    } catch (cause) {
      if (!silent) showToast(cause instanceof Error ? cause.message : t('toast.serversLoadFailed'))
    }
  }

  async function addServer(input: Record<string, unknown>): Promise<void> {
    const { t } = useI18n()
    await api.addServer(input)
    await Promise.all([refreshServers(), refresh(true)])
    showToast(t('toast.serverAdded', { id: String(input.id ?? '') }))
  }

  async function importServers(list: Record<string, unknown>[]): Promise<number> {
    const { t } = useI18n()
    const result = await api.importServers(list)
    await Promise.all([refreshServers(), refresh(true)])
    showToast(t('toast.serversImported', { count: result.servers.length }))
    return result.servers.length
  }

  async function updateServer(id: string, patch: Record<string, unknown>): Promise<void> {
    await api.updateServer(id, patch)
    await Promise.all([refreshServers(), refresh(true)])
  }

  async function removeServer(id: string): Promise<void> {
    const { t } = useI18n()
    await api.removeServer(id)
    await Promise.all([refreshServers(), refresh(true)])
    showToast(t('toast.serverRemoved', { id }))
  }

  async function refreshServer(id: string): Promise<void> {
    const { t } = useI18n()
    await api.refreshServer(id)
    await refreshServers()
    showToast(t('toast.serverRefreshing', { id }))
  }

  async function addEndpoint(input: Record<string, unknown>): Promise<void> {
    const { t } = useI18n()
    await api.addEndpoint(input)
    await refresh(true)
    showToast(t('toast.endpointCreated', { name: String(input.name ?? input.id ?? '') }))
  }

  async function updateEndpoint(id: string, patch: Record<string, unknown>): Promise<void> {
    await api.updateEndpoint(id, patch)
    await refresh(true)
  }

  async function rotateEndpointChannel(id: string): Promise<void> {
    const { t } = useI18n()
    await api.rotateEndpointChannel(id)
    await refresh(true)
    showToast(t('toast.endpointChannelRotated', { id }))
  }

  async function removeEndpoint(id: string): Promise<void> {
    const { t } = useI18n()
    await api.removeEndpoint(id)
    await refresh(true)
    showToast(t('toast.endpointRemoved', { id }))
  }

  async function endpointTools(endpointId: string): Promise<EndpointToolsPayload> {
    return api.endpointTools(endpointId)
  }

  async function callTool(
    input: { server?: string; endpoint?: string; tool: string; arguments: Record<string, unknown> },
    requestOptions?: { signal?: AbortSignal }
  ): Promise<ToolCallResponse> {
    return api.callTool(input, requestOptions)
  }

  async function translateTools(
    input: ToolTranslateInput,
    requestOptions?: { signal?: AbortSignal }
  ): Promise<ToolTranslateResponse> {
    return api.translateTools(input, requestOptions)
  }

  async function evaluatePolicy(input: {
    serverId?: string
    tool: string
    arguments?: Record<string, unknown>
    operation?: string
    command?: string
    targetPath?: string
    cwd?: string
  }): Promise<PolicyExplain> {
    return api.evaluatePolicy(input)
  }

  async function policyStats(): Promise<{ window: number; rules: PolicyStat[] }> {
    return api.policyStats()
  }

  async function copyText(value: string, label?: string): Promise<void> {
    const { t } = useI18n()
    const message = label ?? t('common.copied')
    try {
      await navigator.clipboard.writeText(value)
      showToast(message)
    } catch {
      const textarea = document.createElement('textarea')
      textarea.value = value
      textarea.readOnly = true
      textarea.setAttribute('aria-hidden', 'true')
      textarea.style.position = 'fixed'
      textarea.style.left = '-9999px'
      textarea.style.top = '0'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      try {
        if (document.execCommand('copy')) showToast(message)
      } finally {
        textarea.remove()
      }
    }
  }

  function onApproval(listener: (approval: ApprovalRequest) => void): () => void {
    approvalListeners.add(listener)
    return () => approvalListeners.delete(listener)
  }

  return {
    api,
    realtime,
    baseUrl: api.baseUrl,
    state,
    servers,
    logs,
    pending,
    history,
    connected,
    error,
    busy,
    toast,
    config,
    status,
    plugins,
    catalog,
    endpoints,
    tools,
    pendingCount,
    start,
    stop,
    refresh,
    refreshApprovalHistory,
    saveConfig,
    resolveApproval,
    relayAction,
    rotateChannel,
    localRelayAction,
    startTunnel,
    startAuthLogin,
    stopTunnel,
    saveCustomIngress,
    clearIngress,
    testMcpEndpoint,
    clearLogs,
    fetchCommands,
    refreshServers,
    addServer,
    importServers,
    updateServer,
    removeServer,
    refreshServer,
    addEndpoint,
    updateEndpoint,
    rotateEndpointChannel,
    removeEndpoint,
    endpointTools,
    callTool,
    translateTools,
    evaluatePolicy,
    policyStats,
    copyText,
    showToast,
    onApproval
  }
}

export type CenterClient = ReturnType<typeof createCenterClient>

export const CENTER_CLIENT_KEY: InjectionKey<CenterClient> = Symbol('mcp-center-client')

let defaultClient: CenterClient | null = null

export function getDefaultCenterClient(): CenterClient {
  if (!defaultClient) {
    defaultClient = createCenterClient({ syncTheme: true, syncLocale: true })
  }
  return defaultClient
}

export function useCenter(): CenterClient {
  return inject(CENTER_CLIENT_KEY, null) ?? getDefaultCenterClient()
}
