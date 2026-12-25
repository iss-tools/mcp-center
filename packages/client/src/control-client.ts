import {
  DEFAULT_API_ENDPOINTS,
  McpCenterApiError,
  type ApiKeyPublic,
  type ApprovalGrantRoot,
  type CenterApi,
  type CenterApiEndpoints,
  type CenterApiOptions,
  type CenterOkResponse,
  type CommandHistoryPayload,
  type ConsoleApiKeyCreateInput,
  type ConsoleApiKeyUpdateInput,
  type ConsoleAppConfig,
  type ConsoleServerEntry,
  type ConsoleStatePayload,
  type EndpointToolsPayload,
  type IngressStatus,
  type McpProbeInput,
  type McpProbeResult,
  type OAuthGrantPublic,
  type PendingOAuthAuthorization,
  type PolicyEvaluateInput,
  type PolicyExplain,
  type PolicyStat,
  type SaveConfigResponse,
  type ToolCallInput,
  type ToolCallResponse,
  type ToolTranslateInput,
  type ToolTranslateResponse,
  type ApprovalRequest
} from '@iss-ai/mcp-center-shared'

export function normalizeBaseUrl(baseUrl?: string): string {
  return (baseUrl ?? '').trim().replace(/\/+$/, '')
}

export function createControlApi(options: CenterApiOptions = {}): CenterApi {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const fetchImpl = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  const endpoints: CenterApiEndpoints = {
    ...DEFAULT_API_ENDPOINTS,
    ...options.endpoints
  }

  function resolveUrl(path: string): string {
    const rewritten = options.resolvePath ? options.resolvePath(path) : path
    if (/^https?:\/\//i.test(rewritten)) return rewritten
    const normalizedPath = rewritten.startsWith('/') ? rewritten : `/${rewritten}`
    return `${baseUrl}${normalizedPath}`
  }

  async function resolveHeaders(): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    if (options.headers) {
      Object.assign(out, typeof options.headers === 'function' ? await options.headers() : options.headers)
    }
    if (options.getHeaders) {
      Object.assign(out, await options.getHeaders())
    }
    return out
  }

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const method = init?.method ?? 'GET'
    const dynamicHeaders = await resolveHeaders()
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...dynamicHeaders,
      ...(init?.headers as Record<string, string> | undefined)
    }
    if (method !== 'GET' && method !== 'HEAD') headers['x-mcp-center'] = '1'
    if (init?.body) headers['content-type'] = 'application/json'

    const url = resolveUrl(path)
    const response = await fetchImpl(url, { ...init, headers })
    if (response.status === 401) {
      options.onUnauthorized?.()
    }
    const text = await response.text()
    let data: { error?: string; message?: string; code?: string } | null = null
    if (text) {
      try {
        data = JSON.parse(text) as { error?: string; message?: string; code?: string }
      } catch {
        const detail = text.replace(/\s+/g, ' ').slice(0, 120)
        throw new McpCenterApiError(`Request failed (${response.status}): ${detail}`, {
          status: response.status,
          url,
          details: text
        })
      }
    }
    if (!response.ok) {
      throw new McpCenterApiError(data?.error ?? data?.message ?? `Request failed (${response.status})`, {
        status: response.status,
        code: data?.code,
        url,
        details: data
      })
    }
    return data as T
  }

  return {
    baseUrl,
    endpoints,
    request,
    getState: () => request<ConsoleStatePayload>(endpoints.state),
    getApprovals: () => request<{ pending: ApprovalRequest[]; history: ApprovalRequest[] }>(endpoints.approvals),
    saveConfig: (patch: Partial<ConsoleAppConfig>) =>
      request<SaveConfigResponse>(endpoints.config, {
        method: 'PUT',
        body: JSON.stringify(patch)
      }),
    resolveApproval: (id: string, decision: 'allow' | 'deny', grantRoot?: ApprovalGrantRoot) =>
      request<CenterOkResponse>(endpoints.resolveApproval(id), {
        method: 'POST',
        body: JSON.stringify(grantRoot ? { decision, grantRoot } : { decision })
      }),
    relayAction: (action: 'connect' | 'disconnect' | 'reconnect') =>
      request<CenterOkResponse>(endpoints.relayAction(action), { method: 'POST' }),
    rotateChannel: () => request<{ ok: boolean; channel: string }>(endpoints.rotateChannel, { method: 'POST' }),
    localRelayAction: (action: 'start' | 'stop') =>
      request<{ ok: boolean; localRelay: { lastError?: string } }>(endpoints.localRelayAction(action), {
        method: 'POST'
      }),
    startAuthLogin: () =>
      request<{ ok: boolean; authLogin?: IngressStatus['authLogin'] }>(endpoints.ingressAuthLogin, { method: 'POST' }),
    startTunnel: (hostname?: string, kind?: 'quick' | 'named') =>
      request<CenterOkResponse>(endpoints.ingressTunnelStart, {
        method: 'POST',
        body: JSON.stringify({ hostname: hostname?.trim() || undefined, kind })
      }),
    stopTunnel: () => request<CenterOkResponse>(endpoints.ingressTunnelStop, { method: 'POST' }),
    saveCustomIngress: (origin: string, useAsRelay: boolean) =>
      request<{ ok: boolean; origin: string; config: ConsoleAppConfig }>(endpoints.ingressCustom, {
        method: 'POST',
        body: JSON.stringify({ origin, useAsRelay })
      }),
    clearIngress: () => request<{ ok: boolean; config: ConsoleAppConfig }>(endpoints.ingressLocal, { method: 'POST' }),
    testMcpEndpoint: (input?: McpProbeInput) =>
      request<McpProbeResult>(endpoints.ingressTest, {
        method: 'POST',
        body: JSON.stringify(input ?? {})
      }),
    clearLogs: () => request<CenterOkResponse>(endpoints.logs, { method: 'DELETE' }),
    fetchCommands: (date?: string, limit = 200) => {
      const params = new URLSearchParams()
      if (date) params.set('date', date)
      if (limit) params.set('limit', String(limit))
      const query = params.toString()
      return request<CommandHistoryPayload>(`${endpoints.commands}${query ? `?${query}` : ''}`)
    },
    getServers: () => request<{ servers: ConsoleServerEntry[] }>(endpoints.servers),
    addServer: (input: Record<string, unknown>) =>
      request<{ ok: boolean; server: ConsoleServerEntry }>(endpoints.servers, {
        method: 'POST',
        body: JSON.stringify(input)
      }),
    importServers: (list: Record<string, unknown>[]) =>
      request<{ ok: boolean; servers: ConsoleServerEntry[] }>(endpoints.importServers, {
        method: 'POST',
        body: JSON.stringify({ servers: list })
      }),
    updateServer: (id: string, patch: Record<string, unknown>) =>
      request<CenterOkResponse>(endpoints.serverById(id), {
        method: 'PUT',
        body: JSON.stringify(patch)
      }),
    removeServer: (id: string) => request<CenterOkResponse>(endpoints.serverById(id), { method: 'DELETE' }),
    refreshServer: (id: string) => request<CenterOkResponse>(endpoints.refreshServer(id), { method: 'POST' }),
    startServerOAuth: (id: string) =>
      request<{ ok: boolean; authUrl?: string; status?: string }>(endpoints.serverOAuthStart(id), { method: 'POST' }),
    revokeServerOAuth: (id: string) => request<CenterOkResponse>(endpoints.serverOAuthRevoke(id), { method: 'POST' }),
    addEndpoint: (input: Record<string, unknown>) =>
      request<CenterOkResponse>(endpoints.endpoints, { method: 'POST', body: JSON.stringify(input) }),
    updateEndpoint: (id: string, patch: Record<string, unknown>) =>
      request<CenterOkResponse>(endpoints.endpointById(id), {
        method: 'PUT',
        body: JSON.stringify(patch)
      }),
    removeEndpoint: (id: string) => request<CenterOkResponse>(endpoints.endpointById(id), { method: 'DELETE' }),
    endpointTools: (endpointId: string) =>
      request<EndpointToolsPayload>(`${endpoints.tools}?endpoint=${encodeURIComponent(endpointId)}`),
    callTool: (input: ToolCallInput, requestOptions?: { signal?: AbortSignal }) =>
      request<ToolCallResponse>(endpoints.callTool, {
        method: 'POST',
        body: JSON.stringify(input),
        signal: requestOptions?.signal
      }),
    translateTools: (input: ToolTranslateInput, requestOptions?: { signal?: AbortSignal }) =>
      request<ToolTranslateResponse>(endpoints.translateTools, {
        method: 'POST',
        body: JSON.stringify(input),
        signal: requestOptions?.signal
      }),
    evaluatePolicy: (input: PolicyEvaluateInput) =>
      request<PolicyExplain>(endpoints.evaluatePolicy, {
        method: 'POST',
        body: JSON.stringify(input)
      }),
    policyStats: () => request<{ window: number; rules: PolicyStat[] }>(endpoints.policyStats),
    listApiKeys: () => request<{ apiKeys: ApiKeyPublic[] }>(endpoints.apiKeys),
    createApiKey: (input: ConsoleApiKeyCreateInput) =>
      request<{ ok: boolean; key: ApiKeyPublic; token: string }>(endpoints.apiKeys, {
        method: 'POST',
        body: JSON.stringify(input)
      }),
    updateApiKey: (id: string, patch: ConsoleApiKeyUpdateInput) =>
      request<{ ok: boolean; key: ApiKeyPublic }>(endpoints.apiKeyById(id), {
        method: 'PUT',
        body: JSON.stringify(patch)
      }),
    removeApiKey: (id: string) =>
      request<{ ok: boolean; key: ApiKeyPublic }>(endpoints.apiKeyById(id), { method: 'DELETE' }),
    listOAuthGrants: () => request<{ grants: OAuthGrantPublic[] }>(endpoints.oauthGrants),
    updateOAuthGrant: (id, patch) =>
      request<{ ok: boolean; grant: OAuthGrantPublic }>(endpoints.oauthGrantById(id), {
        method: 'PUT',
        body: JSON.stringify(patch)
      }),
    revokeOAuthGrant: (id: string) => request<CenterOkResponse>(endpoints.oauthGrantById(id), { method: 'DELETE' }),
    listPendingOAuth: () => request<{ pending: PendingOAuthAuthorization[] }>(endpoints.oauthPending),
    resolvePendingOAuth: (id, decision, opts) =>
      request<CenterOkResponse>(endpoints.oauthResolvePending(id), {
        method: 'POST',
        body: JSON.stringify({
          decision,
          ...(opts?.endpoints ? { endpoints: opts.endpoints } : {}),
          ...(opts?.scopes ? { scopes: opts.scopes } : {}),
          ...(opts?.tools ? { tools: opts.tools } : {})
        })
      }),
    getOpenApiSpec: <T = Record<string, unknown>>() => request<T>(endpoints.openApiSpec)
  }
}
