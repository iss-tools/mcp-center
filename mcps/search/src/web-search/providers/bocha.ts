import { BaseWebSearchProvider } from './base.js'
import type { WebSearchExecutionConfig, WebSearchResponse, WebSearchResult } from '../types.js'

export class BochaSearchProvider extends BaseWebSearchProvider {
  async search(query: string, execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse> {
    const apiKey = this.resolveApiKey()
    if (!apiKey) {
      throw new Error(`[BochaSearchProvider] Missing required API key.`)
    }

    const url = this.resolveApiUrl('https://api.bochaai.com', '/v1/web-search')
    const maxResults = execConfig.maxResults ?? 5

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        query,
        count: maxResults,
        summary: true
      }),
      signal
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(`[BochaSearchProvider] HTTP ${response.status}: ${errText || response.statusText}`)
    }

    const data = (await response.json()) as {
      data?: {
        webPages?: {
          value?: Array<{
            name?: string
            url?: string
            snippet?: string
            summary?: string
            dateLastCrawled?: string
          }>
        }
      }
    }

    const webPages = data.data?.webPages?.value || []
    const results: WebSearchResult[] = webPages.slice(0, maxResults).map((item) => ({
      title: item.name || '',
      url: item.url || '',
      content: item.summary || item.snippet || '',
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
