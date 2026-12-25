import type {
  WebSearchProviderConfig,
  WebSearchExecutionConfig,
  WebSearchResponse,
  WebSearchResult,
  WebSearchProviderType,
  WebFetchExecutionConfig,
  WebFetchResponse,
  WebFetchResult,
  HtmlContentParser
} from './types.js'
import { ApiKeyRotationState } from './rotation.js'
import { filterWebSearchResponseWithBlacklist, isUrlInBlacklist } from './blacklist.js'
import { createWebSearchProvider, type WebSearchProviderConstructor } from './providers/index.js'
import { createWebReader } from './readers/index.js'
import { attachWebSearchCitations } from './citation.js'

const CACHE_TTL_MS = 5 * 60_000
const MAX_CACHE_ENTRIES = 100
const FETCH_CONCURRENCY = 4

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

function cacheGet<T>(map: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const entry = map.get(key)
  if (!entry) return undefined
  if (entry.expiresAt <= Date.now()) {
    map.delete(key)
    return undefined
  }
  return entry.value
}

function cacheSet<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, ttlMs = CACHE_TTL_MS): void {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs })
}

function buildEffectiveQuery(query: string, config: WebSearchExecutionConfig): string {
  const parts = [query]
  if (config.site) {
    const sites = (Array.isArray(config.site) ? config.site : [config.site])
      .map((s) =>
        s
          .trim()
          .replace(/^https?:\/\//i, '')
          .replace(/\/.*$/, '')
      )
      .filter(Boolean)
    if (sites.length === 1) {
      if (!/\bsite:/i.test(query)) parts.push(`site:${sites[0]}`)
    } else if (sites.length > 1) {
      if (!/\bsite:/i.test(query)) parts.push(`(${sites.map((s) => `site:${s}`).join(' OR ')})`)
    }
  }
  if (config.timeRange) {
    const now = new Date()
    const days =
      config.timeRange === 'day' ? 1 : config.timeRange === 'week' ? 7 : config.timeRange === 'month' ? 30 : 365
    const since = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10)
    if (!/\bafter:/i.test(query)) parts.push(`after:${since}`)
  }
  return parts.join(' ')
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length)
  let nextIdx = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = nextIdx
      if (idx >= items.length) return
      nextIdx += 1
      out[idx] = await worker(items[idx]!, idx)
    }
  })
  await Promise.all(runners)
  return out
}

export interface WebSearchManagerOptions {
  /** 默认使用的搜索服务商标识 */
  defaultProviderId?: WebSearchProviderType
  /** 默认使用的网页正文抓取 Reader 标识，默认为 'direct' */
  defaultReaderProviderId?: WebSearchProviderType
  /** 已配置的服务商列表 */
  providers?: WebSearchProviderConfig[]
  /** 全局默认搜索配置 */
  defaultConfig?: WebSearchExecutionConfig
  /** 全局默认网页抓取配置 */
  defaultFetchConfig?: WebFetchExecutionConfig
  /** 允许外部注入自定义 Provider 构造类 */
  customProviders?: Record<string, WebSearchProviderConstructor>
  /** 允许外部注入自定义 HTML 正文解析器 */
  customHtmlParser?: HtmlContentParser
}

/**
 * 网页搜索与正文抓取总控调度器 (WebSearchManager)
 *
 * 负责调度搜索引擎与 Reader 驱动、多 Key 轮换、多 Provider 异常与空结果自动降级、
 * 短时 TTL 缓存、有限并发批量抓取、黑名单过滤、正文提取与文本预算截断。
 */
export class WebSearchManager {
  private readonly providers = new Map<string, WebSearchProviderConfig>()
  private readonly rotationState = new ApiKeyRotationState()
  private readonly searchCache = new Map<string, CacheEntry<WebSearchResponse>>()
  private readonly fetchCache = new Map<string, CacheEntry<{ result: WebFetchResult; providerId: string }>>()
  private defaultProviderId: WebSearchProviderType = 'tavily'
  private defaultReaderProviderId: WebSearchProviderType = 'direct'
  private defaultConfig: WebSearchExecutionConfig = {
    maxResults: 5,
    timeoutMs: 15000
  }
  private defaultFetchConfig: WebFetchExecutionConfig = {
    cutoffLimit: 4000,
    timeoutMs: 20000
  }
  private readonly customProviders: Record<string, WebSearchProviderConstructor> = {}
  private readonly customHtmlParser?: HtmlContentParser

  constructor(options: WebSearchManagerOptions = {}) {
    if (options.defaultProviderId) {
      this.defaultProviderId = options.defaultProviderId
    }
    if (options.defaultReaderProviderId) {
      this.defaultReaderProviderId = options.defaultReaderProviderId
    }
    if (options.defaultConfig) {
      this.defaultConfig = { ...this.defaultConfig, ...options.defaultConfig }
    }
    if (options.defaultFetchConfig) {
      this.defaultFetchConfig = { ...this.defaultFetchConfig, ...options.defaultFetchConfig }
    }
    if (options.customProviders) {
      this.customProviders = { ...options.customProviders }
    }
    if (options.customHtmlParser) {
      this.customHtmlParser = options.customHtmlParser
    }
    if (options.providers) {
      for (const p of options.providers) {
        this.registerProvider(p)
      }
    }
  }

  registerProvider(config: WebSearchProviderConfig): void {
    this.providers.set(config.id, config)
  }

  getProvider(providerId?: string): WebSearchProviderConfig | undefined {
    return this.providers.get(providerId || this.defaultProviderId)
  }

  setDefaultProvider(providerId: WebSearchProviderType): void {
    this.defaultProviderId = providerId
  }

  setDefaultReaderProvider(providerId: WebSearchProviderType): void {
    this.defaultReaderProviderId = providerId
  }

  clearKeyRotation(): void {
    this.rotationState.clear()
    this.searchCache.clear()
    this.fetchCache.clear()
  }

  /**
   * 执行网页搜索（支持异常降级 + 空结果自动降级 + 短时缓存）
   */
  async search(
    query: string,
    overrideConfig: WebSearchExecutionConfig & { providerId?: WebSearchProviderType } = {},
    signal?: AbortSignal
  ): Promise<WebSearchResponse> {
    const trimmedQuery = query.trim()
    if (!trimmedQuery) {
      return {
        query: '',
        providerId: overrideConfig.providerId || this.defaultProviderId,
        results: []
      }
    }

    const effectiveConfig: WebSearchExecutionConfig = {
      ...this.defaultConfig,
      ...overrideConfig
    }
    const effectiveQuery = buildEffectiveQuery(trimmedQuery, effectiveConfig)

    const primaryId = overrideConfig.providerId || this.defaultProviderId
    const fallbackIds = overrideConfig.fallbackProviderIds || effectiveConfig.fallbackProviderIds || []
    const executionQueue = [primaryId, ...fallbackIds.filter((id) => id !== primaryId)]

    const cacheKey = JSON.stringify({
      q: effectiveQuery,
      queue: executionQueue,
      maxResults: effectiveConfig.maxResults,
      excludeDomains: effectiveConfig.excludeDomains,
      cutoffLimit: effectiveConfig.cutoffLimit
    })
    const cached = cacheGet(this.searchCache, cacheKey)
    if (cached) return cached

    let lastError: unknown
    let emptyFallback: WebSearchResponse | undefined
    const attemptedProviderIds: string[] = []

    for (const providerId of executionQueue) {
      signal?.throwIfAborted()
      const providerConfig = this.providers.get(providerId)

      if (!providerConfig) {
        continue
      }

      attemptedProviderIds.push(providerId)

      try {
        const providerDriver = createWebSearchProvider(providerConfig, this.rotationState, this.customProviders)

        let abortController: AbortController | undefined
        let effectiveSignal = signal
        let rawResponse: WebSearchResponse

        if (effectiveConfig.timeoutMs && effectiveConfig.timeoutMs > 0) {
          abortController = new AbortController()
          const timer = setTimeout(
            () => abortController?.abort(new Error(`Search timeout after ${effectiveConfig.timeoutMs}ms`)),
            effectiveConfig.timeoutMs
          )

          if (signal) {
            signal.addEventListener('abort', () => abortController?.abort(signal.reason), {
              once: true
            })
          }

          effectiveSignal = abortController.signal
          try {
            rawResponse = await providerDriver.search(effectiveQuery, effectiveConfig, effectiveSignal)
          } finally {
            clearTimeout(timer)
          }
        } else {
          rawResponse = await providerDriver.search(effectiveQuery, effectiveConfig, effectiveSignal)
        }

        const processed = this.postProcessSearch(rawResponse, effectiveConfig, attemptedProviderIds)
        if (processed.results.length > 0) {
          cacheSet(this.searchCache, cacheKey, processed)
          return processed
        }
        // 主引擎返回 0 条结果时保留兜底，继续尝试下一个备用引擎
        if (!emptyFallback) emptyFallback = processed
      } catch (err) {
        lastError = err
        if (signal?.aborted) {
          throw err
        }
      }
    }

    if (emptyFallback) {
      return { ...emptyFallback, providerIds: attemptedProviderIds }
    }

    throw (
      lastError ||
      new Error(`[WebSearchManager] All attempted search providers failed: [${attemptedProviderIds.join(', ')}]`)
    )
  }

  /**
   * 抓取一个或多个 URL 的网页正文内容 (Web Fetch)
   * 支持有限并发抓取（CONCURRENCY=4）、多 Reader 自动降级容灾与单页短时缓存。
   */
  async fetchUrls(
    urls: string[],
    overrideConfig: WebFetchExecutionConfig & { providerId?: WebSearchProviderType } = {},
    signal?: AbortSignal
  ): Promise<WebFetchResponse> {
    const validUrls = urls.map((u) => u.trim()).filter((u) => u.startsWith('http://') || u.startsWith('https://'))

    if (validUrls.length === 0) {
      return {
        providerId: overrideConfig.providerId || this.defaultReaderProviderId,
        urls: [],
        results: []
      }
    }

    const effectiveConfig: WebFetchExecutionConfig = {
      ...this.defaultFetchConfig,
      ...overrideConfig
    }

    const allowedUrls = validUrls.filter((u) => !isUrlInBlacklist(u, effectiveConfig.excludeDomains))

    if (allowedUrls.length === 0) {
      return {
        providerId: overrideConfig.providerId || this.defaultReaderProviderId,
        urls: validUrls,
        results: []
      }
    }

    const primaryId = overrideConfig.providerId || this.defaultReaderProviderId
    const defaultFallbacks = primaryId === 'direct' ? ['jina'] : ['direct']
    const fallbackIds = overrideConfig.fallbackProviderIds || effectiveConfig.fallbackProviderIds || defaultFallbacks
    const executionQueue = [primaryId, ...fallbackIds.filter((id) => id !== primaryId)]

    const hitProviderIds = new Set<string>()

    const results = await mapWithConcurrency(allowedUrls, FETCH_CONCURRENCY, async (url) => {
      signal?.throwIfAborted()
      const cacheKey = JSON.stringify({
        url,
        format: effectiveConfig.format ?? 'markdown',
        queue: executionQueue,
        cutoffLimit: effectiveConfig.cutoffLimit,
        useChinaMirror: effectiveConfig.useChinaMirror
      })
      const cached = cacheGet(this.fetchCache, cacheKey)
      if (cached) {
        hitProviderIds.add(cached.providerId)
        return cached.result
      }

      let lastError: unknown
      for (const providerId of executionQueue) {
        signal?.throwIfAborted()
        const providerConfig = this.providers.get(providerId) || {
          id: providerId as WebSearchProviderType
        }

        try {
          const reader = createWebReader(providerConfig, this.rotationState, this.customHtmlParser)
          const result = await reader.readUrl(url, effectiveConfig, signal)
          hitProviderIds.add(providerId)

          let content = result.content
          if (
            effectiveConfig.cutoffLimit &&
            effectiveConfig.cutoffLimit > 0 &&
            content.length > effectiveConfig.cutoffLimit
          ) {
            content = `${content.slice(0, effectiveConfig.cutoffLimit)}\n\n[Content truncated...]`
          }

          const finalResult: WebFetchResult = { ...result, content }
          cacheSet(this.fetchCache, cacheKey, { result: finalResult, providerId })
          return finalResult
        } catch (err) {
          lastError = err
          if (signal?.aborted) throw err
          // 安全策略拦截（如 SSRF 私网地址）禁止降级到其他 Reader
          if (err instanceof Error && err.message.includes('出于安全策略')) {
            break
          }
        }
      }

      return {
        title: url,
        url,
        content: `[Failed to fetch content from ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}]`,
        sourceInput: url
      }
    })

    const citedResults = attachWebSearchCitations(results, 'f')

    return {
      providerId: primaryId,
      providerIds: Array.from(hitProviderIds),
      urls: allowedUrls,
      results: citedResults
    }
  }

  private postProcessSearch(
    rawResponse: WebSearchResponse,
    config: WebSearchExecutionConfig,
    attemptedProviderIds: string[]
  ): WebSearchResponse {
    const filtered = filterWebSearchResponseWithBlacklist(rawResponse, config.excludeDomains)

    let processedResults = filtered.results
    if (config.cutoffLimit && config.cutoffLimit > 0 && processedResults.length > 0) {
      const perResultLimit = Math.max(50, Math.floor(config.cutoffLimit / processedResults.length))
      processedResults = processedResults.map((item: WebSearchResult) => {
        if (item.content.length > perResultLimit) {
          return {
            ...item,
            content: `${item.content.slice(0, perResultLimit)}...`
          }
        }
        return item
      })
    }

    return {
      ...filtered,
      providerIds: attemptedProviderIds,
      results: processedResults
    }
  }
}
