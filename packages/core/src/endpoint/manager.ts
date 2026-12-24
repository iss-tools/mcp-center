import {
  normalizeEndpoint,
  serverEndpoint,
  type CatalogTool,
  type Endpoint,
  type EndpointKind,
  type EndpointSummary,
  type ServerEntry
} from '@iss-ai/mcp-center-shared'
import { generateChannel } from '../config/index.js'
import { assertSingleStdio, buildView, endpointSlug, viewTools } from './index.js'

/**
 * 当前全部出口：分组在前（保持用户创建顺序），后面是每个 MCP 自带的出口。
 *
 * 派生出口不落盘：注册一个 MCP 就自动多一个 `/mcp/<id>`，删掉它地址跟着消失。
 */
export function listAllEndpoints(groups: Endpoint[], servers: ServerEntry[]): Endpoint[] {
  const taken = new Set(groups.map((item) => item.id))
  const derived = servers.filter((entry) => !taken.has(entry.id)).map(serverEndpoint)
  return [...groups, ...derived]
}

export function findEndpointById(groups: Endpoint[], servers: ServerEntry[], id: string): Endpoint | undefined {
  return listAllEndpoints(groups, servers).find((item) => item.id === id)
}

export function getEndpointKind(groups: Endpoint[], id: string): EndpointKind {
  return groups.some((item) => item.id === id) ? 'group' : 'mcp'
}

export function buildEndpointAliases(groups: Endpoint[], globalChannel: string): Record<string, string> {
  const aliases: Record<string, string> = {}
  for (const endpoint of groups) {
    if (!endpoint.enabled || !endpoint.channel) continue
    if (endpoint.channel === globalChannel) continue
    aliases[endpoint.channel] = endpoint.id
  }
  return aliases
}

export function buildEndpointSummaries(
  groups: Endpoint[],
  servers: ServerEntry[],
  catalog: CatalogTool[]
): EndpointSummary[] {
  return listAllEndpoints(groups, servers).map((endpoint) => {
    const view = buildView(endpoint, catalog)
    return {
      kind: getEndpointKind(groups, endpoint.id),
      id: endpoint.id,
      name: endpoint.name,
      description: endpoint.description,
      enabled: endpoint.enabled,
      sources: view.sources,
      allSources: endpoint.sources === '*',
      naming: view.naming,
      transports: endpoint.transports,
      ...(endpoint.channel ? { channel: endpoint.channel } : {}),
      ...(endpoint.tools ? { tools: endpoint.tools } : {}),
      ...(endpoint.auth ? { auth: endpoint.auth } : {}),
      toolCount: viewTools(view, catalog).length,
      path: `/mcp/${endpoint.id}`
    }
  })
}

export function assertUniqueEndpointChannels(endpoints: Endpoint[], globalChannel: string): void {
  const seen = new Set<string>([globalChannel])
  for (const item of endpoints) {
    if (!item.channel) continue
    if (seen.has(item.channel)) {
      throw new Error('分组凭证与全局频道或其他分组重复，请更换一个')
    }
    seen.add(item.channel)
  }
}

export function createEndpointRecord(
  input: unknown,
  groups: Endpoint[],
  hasServer: (id: string) => boolean,
  globalChannel: string
): { endpoint: Endpoint; endpoints: Endpoint[] } {
  const raw = (input && typeof input === 'object' ? { ...input } : {}) as Record<string, unknown>
  if (!raw.id) raw.id = endpointSlug(raw.name)
  if (raw.channel === 'auto') raw.channel = generateChannel()
  const endpoint = normalizeEndpoint(raw)
  if (groups.some((item) => item.id === endpoint.id)) {
    throw new Error(`分组 id 已存在：${endpoint.id}`)
  }
  if (hasServer(endpoint.id)) {
    throw new Error(`「${endpoint.id}」已经是某个 MCP 的地址，分组换一个 id`)
  }
  const endpoints = assertSingleStdio([...groups, endpoint])
  assertUniqueEndpointChannels(endpoints, globalChannel)
  return { endpoint, endpoints }
}

export function updateEndpointRecord(
  id: string,
  patch: unknown,
  groups: Endpoint[],
  hasServer: (id: string) => boolean,
  globalChannel: string
): { endpoint: Endpoint; endpoints: Endpoint[] } {
  const previous = groups.find((item) => item.id === id)
  if (!previous) {
    if (hasServer(id)) throw new Error(`${id} 是 MCP 自带出口，不能按分组编辑`)
    throw new Error(`未找到分组：${id}`)
  }
  const raw = (patch && typeof patch === 'object' ? { ...patch } : {}) as Record<string, unknown>
  if (raw.channel === 'auto') raw.channel = generateChannel()
  // id 是地址的一部分，改它等于换一个分组，所以只接受非 id 字段的更新。
  const endpoint = normalizeEndpoint({ ...raw, id }, previous)
  const endpoints = assertSingleStdio(groups.map((item) => (item.id === id ? endpoint : item)))
  assertUniqueEndpointChannels(endpoints, globalChannel)
  return { endpoint, endpoints }
}

export function rotateEndpointChannelRecord(
  id: string,
  groups: Endpoint[],
  hasServer: (id: string) => boolean,
  globalChannel: string
): { endpoint: Endpoint; endpoints: Endpoint[] } {
  const previous = groups.find((item) => item.id === id)
  if (!previous) {
    if (hasServer(id)) throw new Error(`${id} 是 MCP 自带出口，不支持分组凭证`)
    throw new Error(`未找到分组：${id}`)
  }
  const endpoint = normalizeEndpoint({ id, channel: generateChannel() }, previous)
  const endpoints = groups.map((item) => (item.id === id ? endpoint : item))
  assertUniqueEndpointChannels(endpoints, globalChannel)
  return { endpoint, endpoints }
}

export function removeEndpointRecord(
  id: string,
  groups: Endpoint[],
  hasServer: (id: string) => boolean
): { endpoint: Endpoint; endpoints: Endpoint[] } {
  const endpoint = groups.find((item) => item.id === id)
  if (!endpoint) {
    if (hasServer(id)) throw new Error(`${id} 是 MCP 自带出口：要关掉它，请停用或删除那个 MCP`)
    throw new Error(`未找到分组：${id}`)
  }
  return { endpoint, endpoints: groups.filter((item) => item.id !== id) }
}
