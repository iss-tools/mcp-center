import { BaseWebSearchProvider } from './base.js'
import type { WebSearchExecutionConfig, WebSearchResponse, WebSearchResult } from '../types.js'

/**
 * 百度搜索免费免 API Key 驱动 (Baidu Web Search)
 * 通过标准 User-Agent 获取百度搜索结果页并提取结构化标题、链接与摘要
 */
export class BaiduSearchProvider extends BaseWebSearchProvider {
  async search(query: string, execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse> {
    const maxResults = execConfig.maxResults ?? 8
    const searchUrl = `https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=${Math.min(maxResults * 2, 20)}`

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
      throw new Error(`[BaiduSearchProvider] HTTP ${response.status}: ${response.statusText}`)
    }

    const html = await response.text()
    const results = this.parseBaiduHtml(html, query, maxResults)

    return {
      query,
      providerId: this.config.id,
      results
    }
  }

  /**
   * 解析百度搜索结果 HTML
   */
  public parseBaiduHtml(html: string, query: string, maxResults: number): WebSearchResult[] {
    const results: WebSearchResult[] = []

    // 匹配包含 result 或 c-container 的百度搜索结果块
    const blocks = html.split(/<div[^>]*class="[^"]*(?:result|c-container)[^"]*"[^>]*>/i)

    for (let i = 1; i < blocks.length && results.length < maxResults; i++) {
      const block = blocks[i] ?? ''

      // 提取标题与链接 (<h3 class="..."><a href="...">...</a></h3>)
      const h3Match = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i)
      if (!h3Match || !h3Match[1]) continue

      const aMatch = h3Match[1].match(/<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
      if (!aMatch || !aMatch[1] || !aMatch[2]) continue

      const rawUrl = aMatch[1].trim()
      const rawTitle = aMatch[2].replace(/<[^>]+>/g, '').trim()

      // 过滤无效或广告链接
      if (!rawTitle || !rawUrl || rawUrl.startsWith('javascript:')) continue

      // 提取摘要文本
      let snippet = ''
      const abstractMatch =
        block.match(/<div[^>]*class="[^"]*c-abstract[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
        block.match(/<div[^>]*class="[^"]*content-right_[^"]*"[^>]*>([\s\S]*?)<\/div>/i) ||
        block.match(/<span[^>]*class="[^"]*content-right_[^"]*"[^>]*>([\s\S]*?)<\/span>/i)

      if (abstractMatch && abstractMatch[1]) {
        snippet = abstractMatch[1].replace(/<[^>]+>/g, '').trim()
      } else {
        // 兜底提取段落文本
        const pMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i)
        if (pMatch && pMatch[1]) {
          snippet = pMatch[1].replace(/<[^>]+>/g, '').trim()
        }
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
