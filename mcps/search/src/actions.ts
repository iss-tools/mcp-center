import {
  WebSearchManager,
  mapResponseWithCitations,
  newCitePrefix,
  type WebFetchFormat,
  type WebFetchResult,
  type WebSearchProviderConfig,
  type WebSearchProviderType,
  type WebSearchResult
} from './web-search/index.js'

export interface WebContext {
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
  maxOutputChars?: number
  manager?: WebSearchManager
}

export interface WebProviderStatus {
  id: string
  name: string
  requiresKey: boolean
  configured: boolean
  isDefault: boolean
  envHint?: string
}

export interface WebSearchInput {
  query: string
  provider?: string
  maxResults?: number
  site?: string | string[]
  timeRange?: 'day' | 'week' | 'month' | 'year'
  excludeDomains?: string[]
  cutoffLimit?: number
}

export interface WebSearchOutput {
  query: string
  provider: string
  attemptedProviders: string[]
  count: number
  results: WebSearchResult[]
}

export interface WebFetchInput {
  url?: string
  urls?: string[]
  format?: WebFetchFormat
  reader?: 'direct' | 'jina'
  cutoffLimit?: number
  excludeDomains?: string[]
  useChinaMirror?: boolean
}

export interface WebFetchOutput {
  provider: string
  format: WebFetchFormat
  count: number
  results: WebFetchResult[]
}

export interface WebProvidersOutput {
  defaultProvider: string
  fallbackProviders: string[]
  searchProviders: WebProviderStatus[]
  readers: Array<{ id: 'direct' | 'jina'; name: string; configured: boolean }>
}

const PROVIDER_CATALOG: ReadonlyArray<{
  id: WebSearchProviderType
  name: string
  requiresKey: boolean
  envHint?: string
}> = [
  { id: 'duckduckgo', name: 'DuckDuckGo', requiresKey: false },
  { id: 'bing', name: 'Bing', requiresKey: false, envHint: 'BING_SEARCH_API_KEY (optional)' },
  { id: 'baidu', name: 'Baidu', requiresKey: false },
  { id: 'searxng', name: 'SearXNG', requiresKey: false, envHint: 'SEARXNG_URL' },
  { id: 'tavily', name: 'Tavily AI', requiresKey: true, envHint: 'TAVILY_API_KEY' },
  { id: 'google', name: 'Google Custom Search', requiresKey: true, envHint: 'GOOGLE_SEARCH_API_KEY, GOOGLE_SEARCH_CX' },
  { id: 'exa', name: 'Exa', requiresKey: true, envHint: 'EXA_API_KEY' },
  { id: 'jina', name: 'Jina AI', requiresKey: true, envHint: 'JINA_API_KEY' },
  { id: 'bocha', name: 'Bocha AI', requiresKey: true, envHint: 'BOCHA_API_KEY' },
  { id: 'zhipu', name: 'Zhipu Web Search', requiresKey: true, envHint: 'ZHIPU_API_KEY' }
]

function splitKeys(raw?: string): string | string[] | undefined {
  if (!raw?.trim()) return undefined
  const list = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  if (list.length === 0) return undefined
  return list.length === 1 ? list[0] : list
}

export function buildProviderConfigs(env: NodeJS.ProcessEnv = process.env): {
  providers: WebSearchProviderConfig[]
  defaultProviderId: WebSearchProviderType
  fallbackProviderIds: WebSearchProviderType[]
} {
  const providers: WebSearchProviderConfig[] = [
    { id: 'duckduckgo', name: 'DuckDuckGo' },
    {
      id: 'bing',
      name: 'Bing',
      ...(splitKeys(env.BING_SEARCH_API_KEY) ? { apiKey: splitKeys(env.BING_SEARCH_API_KEY) } : {})
    },
    { id: 'baidu', name: 'Baidu' }
  ]

  if (env.SEARXNG_URL?.trim()) {
    providers.push({
      id: 'searxng',
      name: 'SearXNG',
      apiHost: env.SEARXNG_URL.trim(),
      options: {
        ...(env.SEARXNG_USERNAME?.trim() ? { username: env.SEARXNG_USERNAME.trim() } : {}),
        ...(env.SEARXNG_PASSWORD ? { password: env.SEARXNG_PASSWORD } : {}),
        ...(env.SEARXNG_ENGINES?.trim()
          ? {
              engines: env.SEARXNG_ENGINES.split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            }
          : {})
      }
    })
  }

  const keyed: Array<[WebSearchProviderType, string, string | undefined, Record<string, unknown>?]> = [
    ['tavily', 'Tavily AI', env.TAVILY_API_KEY],
    [
      'google',
      'Google Custom Search',
      env.GOOGLE_SEARCH_API_KEY,
      env.GOOGLE_SEARCH_CX?.trim() ? { cx: env.GOOGLE_SEARCH_CX.trim() } : undefined
    ],
    ['exa', 'Exa', env.EXA_API_KEY],
    ['jina', 'Jina AI', env.JINA_API_KEY],
    ['bocha', 'Bocha AI', env.BOCHA_API_KEY],
    ['zhipu', 'Zhipu Web Search', env.ZHIPU_API_KEY]
  ]

  for (const [id, name, rawKey, options] of keyed) {
    const apiKey = splitKeys(rawKey)
    if (!apiKey) continue
    if (id === 'google' && !options?.cx) continue
    providers.push({ id, name, apiKey, ...(options ? { options } : {}) })
  }

  const configuredIds = new Set(providers.map((p) => p.id))
  const requestedDefault = env.MCP_WEB_SEARCH_PROVIDER?.trim()
  const defaultProviderId: WebSearchProviderType =
    requestedDefault && configuredIds.has(requestedDefault) ? requestedDefault : 'duckduckgo'

  const envFallbacks = env.MCP_WEB_SEARCH_FALLBACKS?.split(',')
    .map((s) => s.trim())
    .filter((s) => s && configuredIds.has(s))

  const fallbackProviderIds: WebSearchProviderType[] =
    envFallbacks && envFallbacks.length > 0
      ? envFallbacks
      : (['duckduckgo', 'bing', 'baidu'].filter(
          (id) => id !== defaultProviderId && configuredIds.has(id)
        ) as WebSearchProviderType[])

  return { providers, defaultProviderId, fallbackProviderIds }
}

const managerCache = new Map<string, WebSearchManager>()
const MAX_CACHED_MANAGERS = 8

function managerFingerprint(env: NodeJS.ProcessEnv | undefined, timeoutMs?: number, maxOutputChars?: number): string {
  const e = env ?? process.env
  const relevantKeys = [
    'BING_SEARCH_API_KEY',
    'SEARXNG_URL',
    'SEARXNG_USERNAME',
    'SEARXNG_PASSWORD',
    'SEARXNG_ENGINES',
    'TAVILY_API_KEY',
    'GOOGLE_SEARCH_API_KEY',
    'GOOGLE_SEARCH_CX',
    'EXA_API_KEY',
    'JINA_API_KEY',
    'BOCHA_API_KEY',
    'ZHIPU_API_KEY',
    'MCP_WEB_SEARCH_PROVIDER',
    'MCP_WEB_SEARCH_FALLBACKS'
  ]
  return JSON.stringify({
    env: relevantKeys.map((k) => [k, e[k] ?? '']),
    timeoutMs: timeoutMs ?? 15_000,
    maxOutputChars: maxOutputChars ?? 8_000
  })
}

export function createWebSearchManager(ctx: WebContext = {}): WebSearchManager {
  if (ctx.manager) return ctx.manager
  const key = managerFingerprint(ctx.env, ctx.timeoutMs, ctx.maxOutputChars)
  const cached = managerCache.get(key)
  if (cached) return cached
  const { providers, defaultProviderId, fallbackProviderIds } = buildProviderConfigs(ctx.env)
  const created = new WebSearchManager({
    defaultProviderId,
    defaultReaderProviderId: 'direct',
    providers,
    defaultConfig: {
      maxResults: 6,
      timeoutMs: ctx.timeoutMs ?? 15_000,
      fallbackProviderIds
    },
    defaultFetchConfig: {
      cutoffLimit: ctx.maxOutputChars ?? 8_000,
      timeoutMs: ctx.timeoutMs ?? 20_000
    }
  })
  if (managerCache.size >= MAX_CACHED_MANAGERS) {
    const firstKey = managerCache.keys().next().value
    if (firstKey !== undefined) managerCache.delete(firstKey)
  }
  managerCache.set(key, created)
  return created
}

export async function webSearch(input: WebSearchInput, ctx: WebContext = {}): Promise<WebSearchOutput> {
  const query = input.query.trim()
  if (!query) throw new Error('搜索关键词 query 不能为空')
  const manager = createWebSearchManager(ctx)
  const response = await manager.search(query, {
    ...(input.provider ? { providerId: input.provider } : {}),
    ...(input.maxResults ? { maxResults: input.maxResults } : {}),
    ...(input.site ? { site: input.site } : {}),
    ...(input.timeRange ? { timeRange: input.timeRange } : {}),
    ...(input.excludeDomains?.length ? { excludeDomains: input.excludeDomains } : {}),
    ...(input.cutoffLimit ? { cutoffLimit: input.cutoffLimit } : {})
  })
  const cited = mapResponseWithCitations(response, newCitePrefix())
  return {
    query: response.query,
    provider: response.providerId,
    attemptedProviders: response.providerIds ?? [response.providerId],
    count: cited.length,
    results: cited
  }
}

export async function webFetch(input: WebFetchInput, ctx: WebContext = {}): Promise<WebFetchOutput> {
  const rawUrls = [...(input.url ? [input.url] : []), ...(input.urls ?? [])]
  const urls = Array.from(new Set(rawUrls.map((u) => u.trim()).filter(Boolean)))
  if (urls.length === 0) throw new Error('请提供 url 或 urls 参数')
  const format: WebFetchFormat = input.format ?? 'markdown'
  const manager = createWebSearchManager(ctx)
  const response = await manager.fetchUrls(urls, {
    format,
    ...(input.reader ? { providerId: input.reader } : {}),
    ...(input.cutoffLimit ? { cutoffLimit: input.cutoffLimit } : {}),
    ...(input.excludeDomains?.length ? { excludeDomains: input.excludeDomains } : {}),
    ...(typeof input.useChinaMirror === 'boolean' ? { useChinaMirror: input.useChinaMirror } : {})
  })
  return {
    provider: response.providerId,
    format,
    count: response.results.length,
    results: response.results
  }
}

export async function webProviders(_input: Record<string, never>, ctx: WebContext = {}): Promise<WebProvidersOutput> {
  const env = ctx.env ?? process.env
  const { providers, defaultProviderId, fallbackProviderIds } = buildProviderConfigs(env)
  const configured = new Set(providers.map((p) => p.id))
  return {
    defaultProvider: defaultProviderId,
    fallbackProviders: fallbackProviderIds,
    searchProviders: PROVIDER_CATALOG.map((item) => ({
      id: item.id,
      name: item.name,
      requiresKey: item.requiresKey,
      configured: configured.has(item.id),
      isDefault: item.id === defaultProviderId,
      ...(item.envHint ? { envHint: item.envHint } : {})
    })),
    readers: [
      { id: 'direct', name: 'Direct HTML Reader', configured: true },
      { id: 'jina', name: 'Jina AI Reader', configured: Boolean(env.JINA_API_KEY?.trim()) }
    ]
  }
}
