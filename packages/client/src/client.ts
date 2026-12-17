import type {
  CenterApi,
  CenterApiEndpoints,
  CenterApiOptions,
  CenterRealtimeClient,
  OpenApiClient,
  OpenApiClientOptions
} from '@iss-ai/mcp-center-shared'
import { createControlApi } from './control-client.js'
import { createOpenApiClient } from './open-api-client.js'
import { createWebSocketRealtimeClient, resolveWebSocketUrl } from './realtime.js'

export interface McpCenterClientOptions extends CenterApiOptions {
  /** 可选自定义底层 HTTP API 实现。 */
  api?: CenterApi
  /** 可选自定义实时事件客户端（默认自动使用 WebSocket）。 */
  realtime?: CenterRealtimeClient
  /** 可选自定义 WebSocket 地址（默认根据 baseUrl + endpoints.ws 自动推导）。 */
  wsUrl?: string
  /** 可选 WebSocket 重连间隔（ms，默认 2000ms）。 */
  reconnectDelayMs?: number
  /** 可选 Bearer API Key，供 `client.v1` 访问 `/api/v1/*` 开放接口。 */
  apiKey?: OpenApiClientOptions['apiKey']
}

/**
 * 统一的 MCP Center 远程客户端实例：
 * - 零 Node.js 专属依赖，可在浏览器与 Node.js 中直接运行；
 * - 聚合控制面 HTTP API（`api`）、实时事件通道（`realtime`）与开放 API（`v1`）。
 */
export interface McpCenterClient {
  readonly baseUrl: string
  readonly endpoints: CenterApiEndpoints
  readonly api: CenterApi
  readonly realtime: CenterRealtimeClient
  readonly v1: OpenApiClient
  resolveWsUrl: () => string

  getState: CenterApi['getState']
  readonly approvals: {
    list: CenterApi['getApprovals']
    resolve: CenterApi['resolveApproval']
  }
  readonly config: {
    save: CenterApi['saveConfig']
  }
  readonly servers: {
    list: CenterApi['getServers']
    add: CenterApi['addServer']
    import: CenterApi['importServers']
    update: CenterApi['updateServer']
    remove: CenterApi['removeServer']
    refresh: CenterApi['refreshServer']
  }
  readonly endpointsApi: {
    add: CenterApi['addEndpoint']
    update: CenterApi['updateEndpoint']
    rotateChannel: CenterApi['rotateEndpointChannel']
    remove: CenterApi['removeEndpoint']
  }
  readonly tools: {
    byEndpoint: CenterApi['endpointTools']
    call: CenterApi['callTool']
  }
  readonly policy: {
    evaluate: CenterApi['evaluatePolicy']
    stats: CenterApi['policyStats']
  }
  readonly apiKeys: {
    list: CenterApi['listApiKeys']
    create: CenterApi['createApiKey']
    update: CenterApi['updateApiKey']
    remove: CenterApi['removeApiKey']
    openApiSpec: CenterApi['getOpenApiSpec']
  }
  readonly logs: {
    clear: CenterApi['clearLogs']
    commands: CenterApi['fetchCommands']
  }
  readonly relay: {
    action: CenterApi['relayAction']
    rotateChannel: CenterApi['rotateChannel']
    localAction: CenterApi['localRelayAction']
  }
  readonly ingress: {
    startAuthLogin: CenterApi['startAuthLogin']
    startTunnel: CenterApi['startTunnel']
    stopTunnel: CenterApi['stopTunnel']
    saveCustom: CenterApi['saveCustomIngress']
    clear: CenterApi['clearIngress']
    test: CenterApi['testMcpEndpoint']
  }
}

export function createMcpCenterClient(options: McpCenterClientOptions = {}): McpCenterClient {
  const api = options.api ?? createControlApi(options)

  const resolveWs = () => {
    const rawWsPath = api.endpoints.ws ?? '/ws'
    const wsPath = options.resolvePath ? options.resolvePath(rawWsPath) : rawWsPath
    return resolveWebSocketUrl(api.baseUrl, options.wsUrl, wsPath)
  }

  const realtime =
    options.realtime ?? createWebSocketRealtimeClient(resolveWs, { reconnectDelayMs: options.reconnectDelayMs })

  const v1 = createOpenApiClient({
    baseUrl: api.baseUrl,
    apiKey: options.apiKey,
    getHeaders: options.getHeaders,
    onUnauthorized: options.onUnauthorized,
    fetch: options.fetch
  })

  return {
    baseUrl: api.baseUrl,
    endpoints: api.endpoints,
    api,
    realtime,
    v1,
    resolveWsUrl: resolveWs,
    getState: api.getState,
    approvals: {
      list: api.getApprovals,
      resolve: api.resolveApproval
    },
    config: {
      save: api.saveConfig
    },
    servers: {
      list: api.getServers,
      add: api.addServer,
      import: api.importServers,
      update: api.updateServer,
      remove: api.removeServer,
      refresh: api.refreshServer
    },
    endpointsApi: {
      add: api.addEndpoint,
      update: api.updateEndpoint,
      rotateChannel: api.rotateEndpointChannel,
      remove: api.removeEndpoint
    },
    tools: {
      byEndpoint: api.endpointTools,
      call: api.callTool
    },
    policy: {
      evaluate: api.evaluatePolicy,
      stats: api.policyStats
    },
    apiKeys: {
      list: api.listApiKeys,
      create: api.createApiKey,
      update: api.updateApiKey,
      remove: api.removeApiKey,
      openApiSpec: api.getOpenApiSpec
    },
    logs: {
      clear: api.clearLogs,
      commands: api.fetchCommands
    },
    relay: {
      action: api.relayAction,
      rotateChannel: api.rotateChannel,
      localAction: api.localRelayAction
    },
    ingress: {
      startAuthLogin: api.startAuthLogin,
      startTunnel: api.startTunnel,
      stopTunnel: api.stopTunnel,
      saveCustom: api.saveCustomIngress,
      clear: api.clearIngress,
      test: api.testMcpEndpoint
    }
  }
}
