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
 * 负责调度搜索引擎与 Reader 驱动、多 Key 轮换、多 Provider 降级容灾、黑名单过滤、正文提取与文本预算截断
 */
export class WebSearchManager {
  private readonly providers = new Map<string, WebSearchProviderConfig>()
  private readonly rotationState = new ApiKeyRotationState()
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

  /**
   * 注册或更新一个搜索/抓取服务商配置
   */
  registerProvider(config: WebSearchProviderConfig): void {
    this.providers.set(config.id, config)
  }

  /**
   * 获取指定或默认服务商配置
   */
  getProvider(providerId?: string): WebSearchProviderConfig | undefined {
    return this.providers.get(providerId || this.defaultProviderId)
  }

  /**
   * 设置默认搜索服务商
   */
  setDefaultProvider(providerId: WebSearchProviderType): void {
    this.defaultProviderId = providerId
  }

  /**
   * 设置默认正文抓取 Reader 服务商 (如 'direct' 或 'jina')
   */
  setDefaultReaderProvider(providerId: WebSearchProviderType): void {
    this.defaultReaderProviderId = providerId
  }

  /**
   * 清除 Key 轮转状态缓存
   */
  clearKeyRotation(): void {
    this.rotationState.clear()
  }

  /**
   * 执行网页搜索
   *
   * @param query 检索词
   * @param overrideConfig 针对本轮搜索的临时配置覆盖
   * @param signal 可选的中止信号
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

    const primaryId = overrideConfig.providerId || this.defaultProviderId
    const fallbackIds = overrideConfig.fallbackProviderIds || effectiveConfig.fallbackProviderIds || []
    const executionQueue = [primaryId, ...fallbackIds.filter((id) => id !== primaryId)]

    let lastError: unknown
    const attemptedProviderIds: string[] = []

    for (const providerId of executionQueue) {
      signal?.throwIfAborted()
      const providerConfig = this.providers.get(providerId)

      // 若未配置该服务商，尝试跳过至下一备选
      if (!providerConfig) {
        continue
      }

      attemptedProviderIds.push(providerId)

      try {
        const providerDriver = createWebSearchProvider(providerConfig, this.rotationState, this.customProviders)

        // 超时控制
        let abortController: AbortController | undefined
        let effectiveSignal = signal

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
            const rawResponse = await providerDriver.search(trimmedQuery, effectiveConfig, effectiveSignal)
            clearTimeout(timer)
            return this.postProcessSearch(rawResponse, effectiveConfig, attemptedProviderIds)
          } catch (err) {
            clearTimeout(timer)
            throw err
          }
        } else {
          const rawResponse = await providerDriver.search(trimmedQuery, effectiveConfig, effectiveSignal)
          return this.postProcessSearch(rawResponse, effectiveConfig, attemptedProviderIds)
        }
      } catch (err) {
        lastError = err
        if (signal?.aborted) {
          throw err
        }
      }
    }

    throw (
      lastError ||
      new Error(`[WebSearchManager] All attempted search providers failed: [${attemptedProviderIds.join(', ')}]`)
    )
  }

  /**
   * 抓取一个或多个 URL 的网页正文内容 (Web Fetch)
   * 支持多 Reader 自动降级容灾 (如 direct 本地直抓 -> jina 云端解析)
   *
   * @param urls 待抓取的网页 URL 列表
   * @param overrideConfig 针对本轮抓取的临时配置覆盖
   * @param signal 可选的中止信号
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

    // 黑名单过滤 URL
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

    const results: WebFetchResult[] = []
    const hitProviderIds = new Set<string>()

    for (const url of allowedUrls) {
      signal?.throwIfAborted()
      let fetchSucceeded = false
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

          // 单项文本截断
          let content = result.content
          if (
            effectiveConfig.cutoffLimit &&
            effectiveConfig.cutoffLimit > 0 &&
            content.length > effectiveConfig.cutoffLimit
          ) {
            content = `${content.slice(0, effectiveConfig.cutoffLimit)}\n\n[Content truncated...]`
          }

          results.push({
            ...result,
            content
          })

          fetchSucceeded = true
          break // 当前 URL 抓取成功，处理下一个 URL
        } catch (err) {
          lastError = err
          if (signal?.aborted) throw err
          // 降级尝试下一个 Reader
        }
      }

      if (!fetchSucceeded) {
        // 如果所有 Reader 均失败，记录一条错误提示结果，避免全盘崩溃
        results.push({
          title: url,
          url,
          content: `[Failed to fetch content from ${url}: ${lastError instanceof Error ? lastError.message : String(lastError)}]`,
          sourceInput: url
        })
      }
    }

    // 注入引用标记编号
    const citedResults = attachWebSearchCitations(results, 'f')

    return {
      providerId: primaryId,
      providerIds: Array.from(hitProviderIds),
      urls: allowedUrls,
      results: citedResults
    }
  }

  /**
   * 搜索结果后处理管道：域名黑名单过滤与截断压缩
   */
  private postProcessSearch(
    rawResponse: WebSearchResponse,
    config: WebSearchExecutionConfig,
    attemptedProviderIds: string[]
  ): WebSearchResponse {
    // 1. 域名黑名单过滤
    const filtered = filterWebSearchResponseWithBlacklist(rawResponse, config.excludeDomains)

    // 2. 文本长度截断 (Cutoff)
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
