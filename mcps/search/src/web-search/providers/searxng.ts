import { BaseWebSearchProvider } from './base.js'
import type { WebSearchExecutionConfig, WebSearchResponse, WebSearchResult } from '../types.js'

export class SearxngSearchProvider extends BaseWebSearchProvider {
  async search(query: string, execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse> {
    const defaultHost = 'http://127.0.0.1:8080'
    const baseUrl = this.resolveApiUrl(defaultHost, '/search')
    const maxResults = execConfig.maxResults ?? 5

    const url = new URL(baseUrl)
    url.searchParams.set('q', query)
    url.searchParams.set('format', 'json')

    // 支持自定义 engines 参数 (例如 ["google", "bing", "baidu"] 或 "google,bing,baidu")
    const rawEngines = this.config.options?.engines
    if (Array.isArray(rawEngines) && rawEngines.length > 0) {
      url.searchParams.set('engines', rawEngines.join(','))
    } else if (typeof rawEngines === 'string' && rawEngines.trim()) {
      url.searchParams.set('engines', rawEngines.trim())
    }

    const headers: Record<string, string> = {
      Accept: 'application/json'
    }

    // 1. 优先支持 HTTP Basic Auth (用户名与密码认证)
    const basicUser =
      (this.config.options?.basicAuthUsername as string) || (this.config.options?.username as string) || ''
    const basicPass =
      (this.config.options?.basicAuthPassword as string) || (this.config.options?.password as string) || ''

    if (basicUser) {
      const credentials = Buffer.from(`${basicUser}:${basicPass}`).toString('base64')
      headers.Authorization = `Basic ${credentials}`
    } else {
      // 2. 兼容自定义反向代理使用的 Bearer Token
      const apiKey = this.resolveApiKey()
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`
      }
      // 3. 若均未配置，SearXNG 直接匿名发起请求 (免认证实例)
    }

    const response = await fetch(url.toString(), {
      method: 'GET',
      headers,
      signal
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(`[SearxngSearchProvider] HTTP ${response.status}: ${errText || response.statusText}`)
    }

    const data = (await response.json()) as {
      results?: Array<{
        title?: string
        url?: string
        content?: string
        publishedDate?: string
        score?: number
      }>
    }

    const rawList = data.results || []
    const results: WebSearchResult[] = rawList.slice(0, maxResults).map((item) => ({
      title: item.title || '',
      url: item.url || '',
      content: item.content || '',
      publishedDate: item.publishedDate,
      score: item.score,
      sourceInput: query
    }))

    return {
      query,
      providerId: this.config.id,
      results
    }
  }
}
