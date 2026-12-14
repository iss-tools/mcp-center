import { useI18n } from '@/composables/useI18n'
import type { ApiKeyPublic, ApiKeyScope } from '@iss-ai/mcp-center-shared'
import type {
  AppConfig,
  ApprovalRequest,
  CommandHistoryPayload,
  EndpointToolsPayload,
  IngressStatus,
  PolicyExplain,
  PolicyStat,
  ServerEntry,
  StatePayload,
  ToolCallResponse
} from '@/types'

export const API_BASE = ((import.meta.env.VITE_API_BASE as string | undefined) ?? '').replace(/\/+$/, '')

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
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

export const centerApi = {
  getState: () => request<StatePayload>('/api/state'),
  getApprovals: () => request<{ pending: ApprovalRequest[]; history: ApprovalRequest[] }>('/api/approvals'),
  saveConfig: (patch: Partial<AppConfig>) =>
    request<{ ok: boolean; config: AppConfig; restartRequired: boolean }>('/api/config', {
      method: 'PUT',
      // 只提交改动字段：整对象回写会用本地缓存的旧值覆盖服务端刚建立的隧道状态。
      body: JSON.stringify(patch)
    }),
  resolveApproval: (id: string, decision: 'allow' | 'deny') =>
    request(`/api/approvals/${encodeURIComponent(id)}`, {
      method: 'POST',
      body: JSON.stringify({ decision })
    }),
  relayAction: (action: 'connect' | 'disconnect' | 'reconnect') => request(`/api/relay/${action}`, { method: 'POST' }),
  rotateChannel: () => request<{ ok: boolean; channel: string }>('/api/relay/rotate-channel', { method: 'POST' }),
  localRelayAction: (action: 'start' | 'stop') =>
    request<{ ok: boolean; localRelay: { lastError?: string } }>(`/api/relay/local/${action}`, { method: 'POST' }),
  startAuthLogin: () =>
    request<{ ok: boolean; authLogin?: IngressStatus['authLogin'] }>('/api/ingress/auth/login', { method: 'POST' }),
  startTunnel: (hostname?: string, kind?: 'quick' | 'named') =>
    request('/api/ingress/tunnel/start', {
      method: 'POST',
      body: JSON.stringify({ hostname: hostname?.trim() || undefined, kind })
    }),
  stopTunnel: () => request('/api/ingress/tunnel/stop', { method: 'POST' }),
  saveCustomIngress: (origin: string, useAsRelay: boolean) =>
    request<{ ok: boolean; origin: string; config: AppConfig }>('/api/ingress/custom', {
      method: 'POST',
      body: JSON.stringify({ origin, useAsRelay })
    }),
  clearIngress: () => request<{ ok: boolean; config: AppConfig }>('/api/ingress/local', { method: 'POST' }),
  clearLogs: () => request('/api/logs', { method: 'DELETE' }),
  fetchCommands: (date?: string, limit = 200) => {
    const params = new URLSearchParams()
    if (date) params.set('date', date)
    params.set('limit', String(limit))
    return request<CommandHistoryPayload>(`/api/commands?${params.toString()}`)
  },
  getServers: () => request<{ servers: ServerEntry[] }>('/api/servers'),
  addServer: (input: Record<string, unknown>) =>
    request<{ ok: boolean; server: ServerEntry }>('/api/servers', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  importServers: (list: Record<string, unknown>[]) =>
    request<{ ok: boolean; servers: ServerEntry[] }>('/api/servers/import', {
      method: 'POST',
      body: JSON.stringify({ servers: list })
    }),
  updateServer: (id: string, patch: Record<string, unknown>) =>
    request(`/api/servers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch)
    }),
  removeServer: (id: string) => request(`/api/servers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  refreshServer: (id: string) => request(`/api/servers/${encodeURIComponent(id)}/refresh`, { method: 'POST' }),
  addEndpoint: (input: Record<string, unknown>) =>
    request('/api/endpoints', { method: 'POST', body: JSON.stringify(input) }),
  updateEndpoint: (id: string, patch: Record<string, unknown>) =>
    request(`/api/endpoints/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch)
    }),
  rotateEndpointChannel: (id: string) =>
    request(`/api/endpoints/${encodeURIComponent(id)}/rotate-channel`, { method: 'POST' }),
  removeEndpoint: (id: string) => request(`/api/endpoints/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  endpointTools: (endpointId: string) =>
    request<EndpointToolsPayload>(`/api/tools?endpoint=${encodeURIComponent(endpointId)}`),
  callTool: (
    input: { server?: string; endpoint?: string; tool: string; arguments: Record<string, unknown> },
    options?: { signal?: AbortSignal }
  ) =>
    request<ToolCallResponse>('/api/tools/call', {
      method: 'POST',
      body: JSON.stringify(input),
      signal: options?.signal
    }),
  evaluatePolicy: (input: {
    serverId?: string
    tool: string
    arguments?: Record<string, unknown>
    operation?: string
    command?: string
    targetPath?: string
    cwd?: string
  }) =>
    request<PolicyExplain>('/api/policy/evaluate', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  policyStats: () => request<{ window: number; rules: PolicyStat[] }>('/api/policy/stats'),
  listApiKeys: () => request<{ apiKeys: ApiKeyPublic[] }>('/api/api-keys'),
  createApiKey: (input: { name: string; scopes: ApiKeyScope[]; endpoints?: string[] }) =>
    request<{ ok: boolean; key: ApiKeyPublic; token: string }>('/api/api-keys', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  updateApiKey: (
    id: string,
    patch: { name?: string; scopes?: ApiKeyScope[]; endpoints?: string[] | null; enabled?: boolean }
  ) =>
    request<{ ok: boolean; key: ApiKeyPublic }>(`/api/api-keys/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch)
    }),
  removeApiKey: (id: string) =>
    request<{ ok: boolean; key: ApiKeyPublic }>(`/api/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
