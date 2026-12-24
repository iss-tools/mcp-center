import { BaseWebSearchProvider } from './base.js'
import type { WebSearchExecutionConfig, WebSearchResponse, WebSearchResult } from '../types.js'

export class TavilySearchProvider extends BaseWebSearchProvider {
  async search(query: string, execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse> {
    const apiKey = this.resolveApiKey()
    if (!apiKey) {
      throw new Error(`[TavilySearchProvider] Missing required API key.`)
    }

    const url = this.resolveApiUrl('https://api.tavily.com', '/search')
    const maxResults = execConfig.maxResults ?? 5

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        max_results: maxResults,
        include_answer: false
      }),
      signal
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(`[TavilySearchProvider] HTTP ${response.status}: ${errText || response.statusText}`)
    }

    const data = (await response.json()) as {
      results?: Array<{
        title?: string
        url?: string
        content?: string
        score?: number
      }>
    }

    const results: WebSearchResult[] = (data.results || []).map((item) => ({
      title: item.title || '',
      url: item.url || '',
      content: item.content || '',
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
