import {
  effectiveNaming,
  endpointAllowsTool,
  resolveEndpointSources,
  type CatalogTool,
  type Endpoint
} from '@iss-ai/mcp-center-shared'

/**
 * 一个出口解析后的运行时视图。
 *
 * 出口本身是配置（哪些源、怎么命名），视图是把它套在当前目录上算出的结果：
 * 实际展开的源、生效的命名策略。目录变化时视图要重算，所以不缓存。
 */
export interface ToolView {
  endpoint: Endpoint
  sources: string[]
  naming: 'flat' | 'qualified'
}

/** 目录里出现过的源；`'*'` 按它展开，判断单源 / 多源也看它。 */
export function catalogSources(catalog: CatalogTool[]): string[] {
  return [...new Set(catalog.map((tool) => tool.serverId))]
}

export function buildView(endpoint: Endpoint, catalog: CatalogTool[]): ToolView {
  const sources = resolveEndpointSources(endpoint, catalogSources(catalog))
  return { endpoint, sources, naming: effectiveNaming(endpoint, sources.length) }
}

/**
 * 把完整目录投影成出口看到的工具列表。
 *
 * 顺序保持目录顺序（即注册顺序），这样控制台里的排列不会随出口变化跳来跳去。
 */
export function viewTools(view: ToolView, catalog: CatalogTool[]): CatalogTool[] {
  const included = new Set(view.sources)
  const tools = catalog
    .filter((tool) => included.has(tool.serverId))
    .filter((tool) => endpointAllowsTool(view.endpoint, tool.tool, tool.serverId))

  if (view.naming === 'qualified') return tools
  return tools.map((tool) => ({ ...tool, qualified: tool.tool }))
}

/**
 * 出口内的工具名是否采用扁平（无前缀）命名。
 */
export function isFlatView(view: ToolView): boolean {
  return view.naming === 'flat'
}

/**
 * stdio 是进程独占的 stdin/stdout，同一时刻只能有一个启用的出口声明它。
 * 需要多个 stdio 出口时用 `--endpoint=` 另起一个进程，而不是在同一个进程里挂两个。
 */
export function assertSingleStdio(endpoints: Endpoint[]): Endpoint[] {
  const declared = endpoints.filter((endpoint) => endpoint.enabled && endpoint.transports.includes('stdio'))
  if (declared.length > 1) {
    throw new Error(
      `stdio 出口只能有一个（当前 ${declared.map((item) => item.id).join('、')}）：一个进程只能占一条 stdin/stdout，其余出口请用 http 或 relay`
    )
  }
  return endpoints
}

/** 从名字生成出口 id；中文名无法 slug 时退化成随机短 id。 */
export function endpointSlug(name: unknown): string {
  const text = typeof name === 'string' ? name.trim().toLowerCase() : ''
  const slug = text
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  if (/^[a-z][a-z0-9-]{1,23}$/.test(slug)) return slug
  return `ep-${Math.random().toString(36).slice(2, 8)}`
}
