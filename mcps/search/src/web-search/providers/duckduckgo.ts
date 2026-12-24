import { BaseWebSearchProvider } from './base.js'
import type { WebSearchExecutionConfig, WebSearchResponse, WebSearchResult } from '../types.js'

/**
 * DuckDuckGo 免费无 API Key 搜索引擎驱动
 * 通过 DuckDuckGo HTML 引擎与 Instant API 进行结构化结果提取
 */
export class DuckDuckGoSearchProvider extends BaseWebSearchProvider {
  async search(query: string, execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse> {
    const maxResults = execConfig.maxResults ?? 8

    try {
      // 1. 优先尝试 DuckDuckGo HTML 端点检索
      const results = await this.searchViaHtml(query, maxResults, signal)
      if (results.length > 0) {
        return {
          query,
          providerId: this.config.id,
          results
        }
      }
    } catch (err: any) {
      if (signal?.aborted) throw err
      // 容错降级
    }

    // 2. 回退尝试 DuckDuckGo Instant Answer API
    const fallbackResults = await this.searchViaApi(query, maxResults, signal)
    return {
      query,
      providerId: this.config.id,
      results: fallbackResults
    }
  }

  /**
   * 通过 DuckDuckGo HTML 搜索页抓取并解析真实网页结果
   */
  private async searchViaHtml(query: string, maxResults: number, signal?: AbortSignal): Promise<WebSearchResult[]> {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7',
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: `q=${encodeURIComponent(query)}`,
      signal
    })

    if (!response.ok) {
      throw new Error(`DuckDuckGo HTML HTTP ${response.status}`)
    }

    const html = await response.text()
    return this.parseDuckDuckGoHtml(html, query, maxResults)
  }

  /**
   * 解析 DuckDuckGo HTML 页面中的结果节点
   */
  private parseDuckDuckGoHtml(html: string, query: string, maxResults: number): WebSearchResult[] {
    const results: WebSearchResult[] = []

    // 匹配包含 result__body 或 result__snippet 的结果块
    const resultBlocks = html.split(/<div[^>]*class="[^"]*result\s+results_links[^"]*"[^>]*>/i)

    for (let i = 1; i < resultBlocks.length && results.length < maxResults; i++) {
      const block = resultBlocks[i] ?? ''

      // 提取标题与链接
      const titleMatch = block.match(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/i)
      if (!titleMatch || !titleMatch[1] || !titleMatch[2]) continue

      const rawUrl = titleMatch[1]
      const rawTitle = titleMatch[2].replace(/<[^>]+>/g, '').trim()

      // 解析真实目标 URL (解开 //duckduckgo.com/l/?uddg=https%3A%2F%2F... 格式)
      let finalUrl = rawUrl
      if (rawUrl.includes('uddg=')) {
        try {
          const match = rawUrl.match(/uddg=([^&]+)/)
          if (match && match[1]) {
            finalUrl = decodeURIComponent(match[1])
          }
        } catch {
          finalUrl = rawUrl
        }
      } else if (rawUrl.startsWith('//')) {
        finalUrl = `https:${rawUrl}`
      }

      // 提取摘要
      const snippetMatch =
        block.match(/<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>(.*?)<\/a>/i) ||
        block.match(/<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>(.*?)<\/div>/i)
      const snippet = snippetMatch?.[1] ? snippetMatch[1].replace(/<[^>]+>/g, '').trim() : ''

      if (rawTitle && finalUrl && finalUrl.startsWith('http')) {
        results.push({
          title: rawTitle,
          url: finalUrl,
          content: snippet || rawTitle,
          sourceInput: query
        })
      }
    }

    return results
  }

  /**
   * 回退：通过 DuckDuckGo Instant Answer API 获取词条和相关主题
   */
  private async searchViaApi(query: string, maxResults: number, signal?: AbortSignal): Promise<WebSearchResult[]> {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json'
      },
      signal
    })

    if (!response.ok) {
      return []
    }

    const data = (await response.json()) as any
    const results: WebSearchResult[] = []

    // 1. 摘要与直答
    if (data.AbstractText && data.AbstractURL) {
      results.push({
        title: data.Heading || query,
        url: data.AbstractURL,
        content: data.AbstractText,
        sourceInput: query
      })
    }

    // 2. 相关主题
    const topics = data.RelatedTopics || []
    for (const topic of topics) {
      if (results.length >= maxResults) break
      if (topic.Text && topic.FirstURL) {
        results.push({
          title: topic.Text.split(' - ')[0] || topic.Text,
          url: topic.FirstURL,
          content: topic.Text,
          sourceInput: query
        })
      }
    }

    return results
  }
}
