import { BaseWebSearchProvider } from './base.js'
import type { WebSearchExecutionConfig, WebSearchResponse, WebSearchResult } from '../types.js'

/**
 * Jina AI Search 服务商驱动 (s.jina.ai)
 * 免 API Key 即可进行基础搜索；配置 API Key 可大幅提升并发与速率限额
 */
export class JinaSearchProvider extends BaseWebSearchProvider {
  async search(query: string, execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse> {
    const defaultHost = 'https://s.jina.ai'
    const rawHost = (this.config.apiHost || defaultHost).replace(/\/+$/, '')
    const requestUrl = `${rawHost}/${encodeURIComponent(query.trim())}`
    const maxResults = execConfig.maxResults ?? 5

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Retain-Images': 'none'
    }

    // Jina 支持完全匿名访问；若用户提供了 API Key 则附带鉴权
    const apiKey = this.resolveApiKey()
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`
    }

    const response = await fetch(requestUrl, {
      method: 'GET',
      headers,
      signal
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      if (response.status === 401) {
        throw new Error(
          'Jina 官方近期已关闭匿名免 Key 检索，请前往 jina.ai 免费获取 API Key (注册即送 100 万免费 Token) 并填入配置'
        )
      }
      throw new Error(`[JinaSearchProvider] HTTP ${response.status}: ${errText || response.statusText}`)
    }

    const data = (await response.json()) as {
      code?: number
      data?: Array<{
        title?: string
        url?: string
        description?: string
        content?: string
      }>
      results?: Array<{
        title?: string
        url?: string
        description?: string
        content?: string
      }>
    }

    const rawList = data.data || data.results || []
    const results: WebSearchResult[] = rawList.slice(0, maxResults).map((item) => ({
      title: item.title || '',
      url: item.url || '',
      content: item.content || item.description || '',
      sourceInput: query
    }))

    return {
      query,
      providerId: this.config.id,
      results
    }
  }
}
