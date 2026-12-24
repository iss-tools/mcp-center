import { BaseWebSearchProvider } from './base.js'
import type { WebSearchExecutionConfig, WebSearchResponse, WebSearchResult } from '../types.js'

/**
 * 微软必应搜索双模驱动 (Bing Search Provider)
 * - 模式 1 (默认免 Key)：直接通过必应网页搜索抓取并结构化解析，无需 API Key
 * - 模式 2 (官方 API)：若填写了 Azure Bing API Key，则自动走微软官方 Cognitive Services API
 */
export class BingSearchProvider extends BaseWebSearchProvider {
  async search(query: string, execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse> {
    const apiKey = this.resolveApiKey()

    if (apiKey) {
      return this.searchViaApi(query, apiKey, execConfig, signal)
    }

    return this.searchViaHtml(query, execConfig, signal)
  }

  /**
   * 免 API Key 模式：抓取 Bing 网页结果并解析
   */
  private async searchViaHtml(
    query: string,
    execConfig: WebSearchExecutionConfig,
    signal?: AbortSignal
  ): Promise<WebSearchResponse> {
    const maxResults = execConfig.maxResults ?? 8
    const searchUrl = `https://www.bing.com/search?q=${encodeURIComponent(query)}&count=${Math.min(maxResults * 2, 20)}`

    const response = await fetch(searchUrl, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      },
      signal
    })

    if (!response.ok) {
      throw new Error(`[BingSearchProvider] HTTP ${response.status}: ${response.statusText}`)
    }

    const html = await response.text()
    const results = this.parseBingHtml(html, query, maxResults)

    return {
      query,
      providerId: this.config.id,
      results
    }
  }

  /**
   * 解析 Bing HTML 结果
   */
  public parseBingHtml(html: string, query: string, maxResults: number): WebSearchResult[] {
    const results: WebSearchResult[] = []

    // Bing 搜索结果通常包裹在 <li class="b_algo"> 中
    const items = html.split(/<li[^>]*class="[^"]*b_algo[^"]*"[^>]*>/i)

    for (let i = 1; i < items.length && results.length < maxResults; i++) {
      const item = items[i] ?? ''

      // 提取标题与链接 <h2><a href="...">...</a></h2>
      const h2Match = item.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)
      if (!h2Match || !h2Match[1]) continue

      const aMatch = h2Match[1].match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
      if (!aMatch || !aMatch[1] || !aMatch[2]) continue

      const rawHref = aMatch[1].trim().replace(/&amp;/g, '&')
      const rawUrl = BingSearchProvider.unwrapBingTrackingUrl(rawHref)
      const rawTitle = aMatch[2].replace(/<[^>]+>/g, '').trim()

      if (!rawTitle || !rawUrl || rawUrl.startsWith('javascript:')) continue

      // 提取摘要
      let snippet = ''
      const captionMatch =
        item.match(/<div[^>]*class="[^"]*b_caption[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
        item.match(/<p[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i)

      if (captionMatch && captionMatch[1]) {
        snippet = captionMatch[1].replace(/<[^>]+>/g, '').trim()
      }

      results.push({
        title: rawTitle,
        url: rawUrl,
        content: snippet || rawTitle,
        sourceInput: query
      })
    }

    return results
  }

  /**
   * 解析并还原 Bing 搜索跳转链接 (https://www.bing.com/ck/a?...&u=a1<base64url>) 为真实目标 URL
   */
  public static unwrapBingTrackingUrl(rawUrl: string): string {
    try {
      const parsed = new URL(rawUrl)
      if (parsed.hostname.endsWith('bing.com') && parsed.pathname.startsWith('/ck/')) {
        const uParam = parsed.searchParams.get('u')
        if (uParam && uParam.startsWith('a1') && uParam.length > 2) {
          const b64 = uParam.slice(2).replace(/-/g, '+').replace(/_/g, '/')
          const padded = b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), '=')
          const decoded = Buffer.from(padded, 'base64').toString('utf8')
          if (/^https?:\/\//i.test(decoded)) {
            return decoded
          }
        }
      }
    } catch {
      // keep rawUrl if not a valid URL
    }
    return rawUrl
  }

  /**
   * 官方 Azure Bing Search API 模式
   */
  private async searchViaApi(
    query: string,
    apiKey: string,
    execConfig: WebSearchExecutionConfig,
    signal?: AbortSignal
  ): Promise<WebSearchResponse> {
    const maxResults = execConfig.maxResults ?? 8
    const defaultHost = 'https://api.bing.microsoft.com'
    const baseUrl = this.resolveApiUrl(defaultHost, '/v7.0/search')

    const url = new URL(baseUrl)
    url.searchParams.set('q', query)
    url.searchParams.set('count', String(Math.min(maxResults, 20)))

    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        'Ocp-Apim-Subscription-Key': apiKey,
        Accept: 'application/json'
      },
      signal
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(`[BingSearchProvider API] HTTP ${response.status}: ${errText || response.statusText}`)
    }

    const data = (await response.json()) as any
    const webPages = data.webPages?.value || []

    const results: WebSearchResult[] = webPages.slice(0, maxResults).map((item: any) => ({
      title: item.name || '',
      url: item.url || '',
      content: item.snippet || '',
      publishedDate: item.dateLastCrawled,
      sourceInput: query
    }))

    return {
      query,
      providerId: this.config.id,
      results
    }
  }
}
