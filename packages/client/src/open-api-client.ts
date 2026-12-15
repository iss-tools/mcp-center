import {
  McpCenterApiError,
  type ConsoleCatalogTool,
  type EndpointSummary,
  type OpenApiClient,
  type OpenApiClientOptions,
  type ServerState,
  type ToolCallInput,
  type ToolCallResponse
} from '@iss-ai/mcp-center-shared'
import { normalizeBaseUrl } from './control-client.js'

/**
 * 外部集成开放 API（`/api/v1/*`）客户端：
 * 面向第三方系统、Agent 或后端服务，自动携带 Bearer API Key 并解包标准响应。
 */
export function createOpenApiClient(options: OpenApiClientOptions = {}): OpenApiClient {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const prefix = (options.prefix ?? '/api/v1').replace(/\/+$/, '')
  const fetchImpl = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))

  async function resolveAuthHeader(): Promise<Record<string, string>> {
    if (!options.apiKey) return {}
    const token = typeof options.apiKey === 'function' ? await options.apiKey() : options.apiKey
    return token?.trim() ? { authorization: `Bearer ${token.trim()}` } : {}
  }

  async function requestV1<T>(subPath: string, init?: RequestInit): Promise<T> {
    const authHeaders = await resolveAuthHeader()
    const extraHeaders = options.getHeaders ? await options.getHeaders() : {}
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...authHeaders,
      ...extraHeaders,
      ...(init?.headers as Record<string, string> | undefined)
    }
    if (init?.body) headers['content-type'] = 'application/json'

    const url = `${baseUrl}${prefix}${subPath.startsWith('/') ? subPath : `/${subPath}`}`
    const response = await fetchImpl(url, { ...init, headers })
    if (response.status === 401) {
      options.onUnauthorized?.()
    }
    const text = await response.text()
    let parsed: { ok?: boolean; data?: T; error?: { code?: string; message?: string } | string } | null = null
    if (text) {
      try {
        parsed = JSON.parse(text) as { ok?: boolean; data?: T; error?: { code?: string; message?: string } | string }
      } catch {
        const detail = text.replace(/\s+/g, ' ').slice(0, 120)
        throw new McpCenterApiError(`Request failed (${response.status}): ${detail}`, {
          status: response.status,
          url,
          details: text
        })
      }
    }
    if (!response.ok || parsed?.ok === false) {
      const errObj = typeof parsed?.error === 'object' ? parsed.error : undefined
      const errMsg =
        errObj?.message ??
        (typeof parsed?.error === 'string' ? parsed.error : undefined) ??
        `Request failed (${response.status})`
      throw new McpCenterApiError(errMsg, {
        status: response.status,
        code: errObj?.code,
        url,
        details: parsed
      })
    }
    if (parsed && typeof parsed === 'object' && 'data' in parsed && parsed.data !== undefined) {
      return parsed.data
    }
    return parsed as T
  }

  return {
    baseUrl,
    prefix,
    health: () => requestV1<{ status: string; version: string; uptimeMs?: number }>('/health'),
    listServers: () => requestV1<{ servers: ServerState[] }>('/servers'),
    listEndpoints: () => requestV1<{ endpoints: EndpointSummary[] }>('/endpoints'),
    listTools: (endpointId?: string) => {
      const query = endpointId ? `?endpoint=${encodeURIComponent(endpointId)}` : ''
      return requestV1<{ endpoint?: unknown; tools: ConsoleCatalogTool[] }>(`/tools${query}`)
    },
    callTool: (input: ToolCallInput, requestOptions?: { signal?: AbortSignal }) =>
      requestV1<ToolCallResponse>('/tools/call', {
        method: 'POST',
        body: JSON.stringify(input),
        signal: requestOptions?.signal
      }),
    getOpenApiSpec: <T = Record<string, unknown>>() => requestV1<T>('/openapi.json'),
    eventsUrl: () => `${baseUrl}${prefix}/events`
  }
}
