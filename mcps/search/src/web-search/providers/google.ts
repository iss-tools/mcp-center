import { BaseWebSearchProvider } from './base.js'
import type { WebSearchExecutionConfig, WebSearchResponse, WebSearchResult } from '../types.js'

/**
 * Google 搜索引擎三模驱动 (Google Search Provider)
 * - 模式 1 (官方商业 API)：配置了 API Key 与 CX (搜索引擎ID)，调用官方 Google Custom Search JSON API
 * - 模式 2 (SearXNG 零 Key 代理，同 Cherry Studio 方案)：若配置了 apiHost，通过 SearXNG 代理 Google 引擎检索
 * - 模式 3 (免 Key 网页抓取模式)：若均未配置，直接通过标准浏览器 User-Agent 抓取 Google 网页并解析结果
 */
export class GoogleSearchProvider extends BaseWebSearchProvider {
  async search(query: string, execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse> {
    const apiKey = this.resolveApiKey()
    const cx = (this.config.options?.cx as string) || ''
    const maxResults = execConfig.maxResults ?? 8

    // 1. 若配置了 Google 官方 API Key 和 CX，调用官方 API
    if (apiKey && cx) {
      return this.searchViaOfficialApi(query, apiKey, cx, maxResults, signal)
    }

    // 2. 若配置了代理 host (例如自建 SearXNG)，通过 SearXNG 代理 Google 引擎免 Key 检索
    if (this.config.apiHost) {
      return this.searchViaSearxng(query, this.config.apiHost, maxResults, signal)
    }

    // 3. 默认免 Key 模式：先尝试直接抓取 Google 搜索结果 HTML
    try {
      const htmlResults = await this.searchViaHtml(query, maxResults, signal)
      if (htmlResults.length > 0) {
        return {
          query,
          providerId: this.config.id,
          results: htmlResults
        }
      }
    } catch (err: any) {
      // 若直接抓取遇到拦截或网络超时，尝试回退本地默认 SearXNG (http://127.0.0.1:8080)
      try {
        return await this.searchViaSearxng(query, 'http://127.0.0.1:8080', maxResults, signal)
      } catch {
        // 如果本地 SearXNG 也未启动，抛出友好指引
        throw new Error(
          `Google 网页检索连接超时或被网络阻断。免 Key 使用 Google 推荐启动本地 SearXNG 代理 (如 http://127.0.0.1:8080 聚合)，或在配置中填入 Google 官方 API Key 与 CX ID。`
        )
      }
    }

    // 兜底尝试本地 SearXNG
    return this.searchViaSearxng(query, 'http://127.0.0.1:8080', maxResults, signal)
  }

  /**
   * 模式 1：Google 官方 Custom Search JSON API
   */
  private async searchViaOfficialApi(
    query: string,
    apiKey: string,
    cx: string,
    maxResults: number,
    signal?: AbortSignal
  ): Promise<WebSearchResponse> {
    const defaultHost = 'https://www.googleapis.com'
    const baseUrl = this.resolveApiUrl(defaultHost, '/customsearch/v1')

    const url = new URL(baseUrl)
    url.searchParams.set('key', apiKey)
    url.searchParams.set('cx', cx)
    url.searchParams.set('q', query)
    url.searchParams.set('num', String(Math.min(maxResults, 10)))

    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(`[GoogleSearchProvider API] HTTP ${response.status}: ${errText || response.statusText}`)
    }

    const data = (await response.json()) as any
    const items = data.items || []

    const results: WebSearchResult[] = items.slice(0, maxResults).map((item: any) => ({
      title: item.title || '',
      url: item.link || '',
      content: item.snippet || '',
      sourceInput: query
    }))

    return {
      query,
      providerId: this.config.id,
      results
    }
  }

  /**
   * 模式 2：通过 SearXNG 代理 Google 引擎检索 (同 Cherry Studio 方案)
   */
  private async searchViaSearxng(
    query: string,
    searxngHost: string,
    maxResults: number,
    signal?: AbortSignal
  ): Promise<WebSearchResponse> {
    const searxngUrl = new URL(this.resolveApiUrl(searxngHost, '/search'))
    searxngUrl.searchParams.set('q', query)
    searxngUrl.searchParams.set('format', 'json')
    searxngUrl.searchParams.set('engines', 'google')

    const response = await fetch(searxngUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal
    })

    if (!response.ok) {
      throw new Error(`[Google via SearXNG] HTTP ${response.status}`)
    }

    const data = (await response.json()) as any
    const rawList = data.results || []
    const results: WebSearchResult[] = rawList.slice(0, maxResults).map((item: any) => ({
      title: item.title || '',
      url: item.url || '',
      content: item.content || item.snippet || '',
      sourceInput: query
    }))

    return {
      query,
      providerId: this.config.id,
      results
    }
  }

  /**
   * 模式 3：免 API Key 网页结果直接抓取
   */
  private async searchViaHtml(query: string, maxResults: number, signal?: AbortSignal): Promise<WebSearchResult[]> {
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}&hl=zh-CN&num=${Math.min(maxResults * 2, 20)}`

    const response = await fetch(searchUrl, {
      method: 'GET',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      },
      signal
    })

    if (!response.ok) {
      throw new Error(`Google HTML HTTP ${response.status}`)
    }

    const html = await response.text()
    return this.parseGoogleHtml(html, query, maxResults)
  }

  /**
   * 解析 Google HTML 搜索结果节点
   */
  public parseGoogleHtml(html: string, query: string, maxResults: number): WebSearchResult[] {
    const results: WebSearchResult[] = []

    // Google 网页块包裹在 class="g" 或 class="MjjYud" 中
    const blocks = html.split(/<div[^>]*class="[^"]*(?:g|MjjYud)[^"]*"[^>]*>/i)

    for (let i = 1; i < blocks.length && results.length < maxResults; i++) {
      const block = blocks[i] ?? ''

      // 提取标题与真实链接 <a href="..."><h3>...</h3></a>
      const aMatch = block.match(/<a[^>]*href="([^"]+)"[^>]*>[\s\S]*?<h3[^>]*>([\s\S]*?)<\/h3>[\s\S]*?<\/a>/i)
      if (!aMatch || !aMatch[1] || !aMatch[2]) continue

      let rawUrl = aMatch[1].trim()
      const rawTitle = aMatch[2].replace(/<[^>]+>/g, '').trim()

      if (!rawTitle || !rawUrl || rawUrl.startsWith('/search') || rawUrl.startsWith('javascript:')) continue

      // 还原 Google 重定向 /url?q=https://... 格式
      if (rawUrl.startsWith('/url?')) {
        try {
          const match = rawUrl.match(/[?&]q=([^&]+)/)
          if (match && match[1]) {
            rawUrl = decodeURIComponent(match[1])
          }
        } catch {
          // ignore
        }
      }

      // 提取摘要文本 (通常在 class="VwiC3b" 或类似容器中)
      let snippet = ''
      const snippetMatch =
        block.match(/<div[^>]*class="[^"]*VwiC3b[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
        block.match(/<span[^>]*class="[^"]*aCOpRe[^"]*"[^>]*>([\s\S]*?)<\/span>/i)

      if (snippetMatch && snippetMatch[1]) {
        snippet = snippetMatch[1].replace(/<[^>]+>/g, '').trim()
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
}
