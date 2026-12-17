import {
  createControlApi,
  normalizeBaseUrl as clientNormalizeBaseUrl,
  type CenterApi,
  type CenterApiOptions
} from '@iss-ai/mcp-center-client'

export {
  DEFAULT_API_ENDPOINTS,
  McpCenterApiError,
  createWebSocketRealtimeClient,
  resolveWebSocketUrl,
  type ApiKeyCreateInput,
  type ApiKeyUpdateInput,
  type CenterApi,
  type CenterApiEndpoints,
  type CenterApiOptions,
  type CenterOkResponse,
  type CenterRealtimeClient,
  type CenterRealtimeEvent,
  type McpCenterApiErrorOptions,
  type McpProbeInput,
  type McpProbeResult,
  type PolicyEvaluateInput,
  type SaveConfigResponse,
  type ToolCallInput,
  type WebSocketRealtimeOptions
} from '@iss-ai/mcp-center-client'

function readEnvApiBase(): string {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
  return (env?.VITE_API_BASE ?? '').replace(/\/+$/, '')
}

export const API_BASE = readEnvApiBase()

export function normalizeBaseUrl(baseUrl?: string): string {
  return clientNormalizeBaseUrl(baseUrl ?? API_BASE)
}

export function createCenterApi(options: CenterApiOptions = {}): CenterApi {
  return createControlApi({
    ...options,
    baseUrl: normalizeBaseUrl(options.baseUrl)
  })
}

export const centerApi = createCenterApi()
export const request = centerApi.request
