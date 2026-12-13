import { computed, ref, shallowRef } from 'vue'
import { useI18n } from '@/composables/useI18n'
import { useTheme } from '@/composables/useTheme'
import type {
  AppConfig,
  ApprovalRequest,
  CommandHistoryPayload,
  EndpointToolsPayload,
  IngressStatus,
  LogEntry,
  PolicyExplain,
  PolicyStat,
  ServerEntry,
  StatePayload,
  ToolCallResponse
} from '@/types'

const API_BASE = ((import.meta.env.VITE_API_BASE as string | undefined) ?? '').replace(/\/+$/, '')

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

let socket: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | undefined
let refreshTimer: ReturnType<typeof setTimeout> | undefined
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method ?? 'GET'
  const headers: Record<string, string> = {
    accept: 'application/json',
    ...(init?.headers as Record<string, string> | undefined)
  }
  if (method !== 'GET' && method !== 'HEAD') headers['x-mcp-center'] = '1'
  if (init?.body) headers['content-type'] = 'application/json'

  const response = await fetch(`${API_BASE}${path}`, { ...init, headers })
  const text = await response.text()
  let data: { error?: string } | null = null
  const { t } = useI18n()
  if (text) {
    try {
      data = JSON.parse(text) as { error?: string }
    } catch {
      // 反向代理返回 HTML 错误页、或服务端异常时，直接把状态码与片段带出来，
      // 而不是抛 "Unexpected token '<'"。
      throw new Error(
        t('api.err.requestDetail', { status: response.status, detail: text.replace(/\s+/g, ' ').slice(0, 120) })
      )
    }
  }
  if (!response.ok) {
    throw new Error(data?.error ?? t('api.err.request', { status: response.status }))
  }
  return data as T
}

function syncAppearance(cfg?: AppConfig): void {
  if (!cfg) return
  useTheme().syncFromConfig(cfg.theme)
  useI18n().syncFromConfig(cfg.locale)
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
    const data = await request<StatePayload>('/api/state')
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
    const data = await request<{ pending: ApprovalRequest[]; history: ApprovalRequest[] }>('/api/approvals')
    pending.value = data.pending
    history.value = data.history
  } catch {
    // history is optional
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

function scheduleReconnect(): void {
  if (!started) return
  if (reconnectTimer) clearTimeout(reconnectTimer)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined
    connectSocket()
  }, 2000)
}

function connectSocket(): void {
  if (!started) return
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return

  let base = API_BASE
  if (!base) base = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`
  else base = base.replace(/^http/i, 'ws')

  try {
    socket = new WebSocket(`${base}/ws`)
  } catch {
    connected.value = false
    socket = null
    scheduleReconnect()
    return
  }

  socket.onopen = () => {
    connected.value = true
  }

  socket.onmessage = (event) => {
    let message: { type: string; data?: unknown }
    try {
      message = JSON.parse(event.data as string)
    } catch {
      return
    }

    if (message.type === 'snapshot') {
      refreshSeq += 1
      applySnapshot(message.data as StatePayload)
      void refreshApprovalHistory()
      void refreshServers(true)
      return
    }
    if (message.type === 'log') {
      enqueueLog(message.data as LogEntry)
      return
    }
    if (message.type === 'approval') {
      const approval = message.data as ApprovalRequest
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
            // ignore listener errors
          }
        }
      }
      return
    }
    if (message.type === 'approval-resolved') {
      const approval = message.data as ApprovalRequest
      pending.value = pending.value.filter((item) => item.id !== approval.id)
      history.value = [approval, ...history.value.filter((item) => item.id !== approval.id)].slice(0, 30)
      if (state.value) state.value.status.pendingApprovals = pending.value.length
      return
    }
    if (message.type === 'config') {
      configSeq += 1
      const nextConfig = message.data as AppConfig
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
        state.value = { ...state.value, status: message.data as StatePayload['status'] }
      } else {
        scheduleRefresh()
      }
    }
  }

  socket.onclose = () => {
    connected.value = false
    socket = null
    scheduleReconnect()
  }

  socket.onerror = () => {
    connected.value = false
  }
}

async function start(): Promise<void> {
  if (started) return
  started = true
  await refresh()
  if (!started) return
  await refreshApprovalHistory()
  if (!started) return
  connectSocket()
}

function stop(): void {
  started = false
  connected.value = false
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = undefined
  }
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
  socket?.close()
  socket = null
}

async function saveConfig(patch: Partial<AppConfig>): Promise<boolean> {
  if (!state.value) return false
  const seq = ++configSeq
  return withBusy(async () => {
    try {
      const result = await request<{ ok: boolean; config: AppConfig; restartRequired: boolean }>('/api/config', {
        method: 'PUT',
        // 只提交改动字段：整对象回写会用本地缓存的旧值覆盖服务端刚建立的隧道状态。
        body: JSON.stringify(patch)
      })
      if (seq === configSeq && state.value) {
        state.value = { ...state.value, config: result.config }
        syncAppearance(result.config)
      }
      const { t } = useI18n()
      showToast(result.restartRequired ? t('toast.savedRestart') : t('toast.saved'))
      scheduleRefresh()
      // 返回「是否保存成功」；端口是否要重启已经在 toast 里说了，调用方不需要它。
      return true
    } catch (cause) {
      const { t } = useI18n()
      showToast(cause instanceof Error ? cause.message : t('toast.saveFailed'))
      return false
    }
  })
}

async function resolveApproval(id: string, decision: 'allow' | 'deny'): Promise<void> {
  const { t } = useI18n()
  await withBusy(async () => {
    try {
      await request(`/api/approvals/${encodeURIComponent(id)}`, {
        method: 'POST',
        body: JSON.stringify({ decision })
      })
      pending.value = pending.value.filter((item) => item.id !== id)
      showToast(decision === 'allow' ? t('toast.approvalAllowed') : t('toast.approvalDenied'))
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t('toast.handleFailed'))
    }
  })
}

async function relayAction(action: 'connect' | 'disconnect' | 'reconnect'): Promise<void> {
  const { t } = useI18n()
  try {
    await request(`/api/relay/${action}`, { method: 'POST' })
    showToast(action === 'disconnect' ? t('toast.relayDisconnected') : t('toast.relayConnecting'))
  } catch (cause) {
    showToast(cause instanceof Error ? cause.message : t('toast.actionFailed'))
  }
}

/**
 * 轮换频道密钥：旧 channel 立刻失效，中继用新密钥重连。
 * 返回是否成功，调用方据此决定要不要提示用户重新复制地址。
 */
async function rotateChannel(): Promise<boolean> {
  const { t } = useI18n()
  return withBusy(async () => {
    try {
      const result = await request<{ ok: boolean; channel: string }>('/api/relay/rotate-channel', {
        method: 'POST'
      })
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
      const result = await request<{ ok: boolean; localRelay: { lastError?: string } }>(`/api/relay/local/${action}`, {
        method: 'POST'
      })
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
      const result = await request<{ ok: boolean; authLogin?: IngressStatus['authLogin'] }>('/api/ingress/auth/login', {
        method: 'POST'
      })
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
      await request('/api/ingress/tunnel/start', {
        method: 'POST',
        body: JSON.stringify({ hostname: hostname?.trim() || undefined, kind })
      })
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
      await request('/api/ingress/tunnel/stop', { method: 'POST' })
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
      const result = await request<{ ok: boolean; origin: string; config: AppConfig }>('/api/ingress/custom', {
        method: 'POST',
        body: JSON.stringify({ origin, useAsRelay })
      })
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
      const result = await request<{ ok: boolean; config: AppConfig }>('/api/ingress/local', { method: 'POST' })
      if (seq === configSeq && state.value) state.value = { ...state.value, config: result.config }
      showToast(t('toast.ingressCleared'))
      scheduleRefresh()
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : t('toast.actionFailed'))
    }
  })
}

async function clearLogs(): Promise<void> {
  const { t } = useI18n()
  try {
    await request('/api/logs', { method: 'DELETE' })
    cancelLogFlush()
    logBuffer = []
    logs.value = []
    showToast(t('toast.logsCleared'))
  } catch (cause) {
    showToast(cause instanceof Error ? cause.message : t('toast.clearFailed'))
  }
}

async function fetchCommands(date?: string, limit = 200): Promise<CommandHistoryPayload> {
  const params = new URLSearchParams()
  if (date) params.set('date', date)
  params.set('limit', String(limit))
  return request<CommandHistoryPayload>(`/api/commands?${params.toString()}`)
}

async function refreshServers(silent = false): Promise<void> {
  const { t } = useI18n()
  try {
    const data = await request<{ servers: ServerEntry[] }>('/api/servers')
    servers.value = data.servers
  } catch (cause) {
    if (!silent) showToast(cause instanceof Error ? cause.message : t('toast.serversLoadFailed'))
  }
}

async function addServer(input: Record<string, unknown>): Promise<void> {
  const { t } = useI18n()
  await request<{ ok: boolean; server: ServerEntry }>('/api/servers', {
    method: 'POST',
    body: JSON.stringify(input)
  })
  await Promise.all([refreshServers(), refresh(true)])
  showToast(t('toast.serverAdded', { id: String(input.id ?? '') }))
}

/**
 * 批量添加（粘贴一份 mcpServers 配置）。
 *
 * 服务端把一批当成一个事务：要么全进，要么一条都不写，所以这里不用处理
 * 「成功了一半」的中间态，失败时把后端给的原因原样弹出来即可。
 */
async function importServers(list: Record<string, unknown>[]): Promise<number> {
  const { t } = useI18n()
  const result = await request<{ ok: boolean; servers: ServerEntry[] }>('/api/servers/import', {
    method: 'POST',
    body: JSON.stringify({ servers: list })
  })
  await Promise.all([refreshServers(), refresh(true)])
  showToast(t('toast.serversImported', { count: result.servers.length }))
  return result.servers.length
}

async function updateServer(id: string, patch: Record<string, unknown>): Promise<void> {
  await request(`/api/servers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch)
  })
  await Promise.all([refreshServers(), refresh(true)])
}

async function removeServer(id: string): Promise<void> {
  const { t } = useI18n()
  await request(`/api/servers/${encodeURIComponent(id)}`, { method: 'DELETE' })
  await Promise.all([refreshServers(), refresh(true)])
  showToast(t('toast.serverRemoved', { id }))
}

async function refreshServer(id: string): Promise<void> {
  const { t } = useI18n()
  await request(`/api/servers/${encodeURIComponent(id)}/refresh`, { method: 'POST' })
  await refreshServers()
  showToast(t('toast.serverRefreshing', { id }))
}

async function addEndpoint(input: Record<string, unknown>): Promise<void> {
  const { t } = useI18n()
  await request('/api/endpoints', { method: 'POST', body: JSON.stringify(input) })
  await refresh(true)
  showToast(t('toast.endpointCreated', { name: String(input.name ?? input.id ?? '') }))
}

async function updateEndpoint(id: string, patch: Record<string, unknown>): Promise<void> {
  await request(`/api/endpoints/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch)
  })
  await refresh(true)
}

async function rotateEndpointChannel(id: string): Promise<void> {
  const { t } = useI18n()
  await request(`/api/endpoints/${encodeURIComponent(id)}/rotate-channel`, { method: 'POST' })
  await refresh(true)
  showToast(t('toast.endpointChannelRotated', { id }))
}

async function removeEndpoint(id: string): Promise<void> {
  const { t } = useI18n()
  await request(`/api/endpoints/${encodeURIComponent(id)}`, { method: 'DELETE' })
  await refresh(true)
  showToast(t('toast.endpointRemoved', { id }))
}

/**
 * 按出口视角取工具清单。客户端的可见名单（前缀、过滤）由服务端算，
 * 前端不复制这套规则，避免调试页与真实出口不一致。
 */
async function endpointTools(endpointId: string): Promise<EndpointToolsPayload> {
  return request<EndpointToolsPayload>(`/api/tools?endpoint=${encodeURIComponent(endpointId)}`)
}

/** 调试调用：`server` 按源直调，`endpoint` 按出口视角调（与客户端同规则）。 */
async function callTool(
  input: {
    server?: string
    endpoint?: string
    tool: string
    arguments: Record<string, unknown>
  },
  options?: { signal?: AbortSignal }
): Promise<ToolCallResponse> {
  return request<ToolCallResponse>('/api/tools/call', {
    method: 'POST',
    body: JSON.stringify(input),
    signal: options?.signal
  })
}

/** 策略试算：不执行、不排队审批，只回显结论与命中规则。 */
async function evaluatePolicy(input: {
  serverId?: string
  tool: string
  arguments?: Record<string, unknown>
  operation?: string
  command?: string
  targetPath?: string
  cwd?: string
}): Promise<PolicyExplain> {
  return request<PolicyExplain>('/api/policy/evaluate', {
    method: 'POST',
    body: JSON.stringify(input)
  })
}

/** 规则命中统计，来自审计日志里带 ruleId 的条目。 */
async function policyStats(): Promise<{ window: number; rules: PolicyStat[] }> {
  return request<{ window: number; rules: PolicyStat[] }>('/api/policy/stats')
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

export function useCenter() {
  return {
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
    evaluatePolicy,
    policyStats,
    copyText,
    showToast,
    onApproval
  }
}
