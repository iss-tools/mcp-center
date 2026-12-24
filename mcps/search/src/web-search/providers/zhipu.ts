import { BaseWebSearchProvider } from './base.js'
import type { WebSearchExecutionConfig, WebSearchResponse, WebSearchResult } from '../types.js'

export class ZhipuSearchProvider extends BaseWebSearchProvider {
  async search(query: string, _execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse> {
    const apiKey = this.resolveApiKey()
    if (!apiKey) {
      throw new Error(`[ZhipuSearchProvider] Missing required API key.`)
    }

    const url = this.resolveApiUrl('https://open.bigmodel.cn', '/api/paas/v4/tools')

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        tool: 'web-search-pro',
        messages: [{ role: 'user', content: query }]
      }),
      signal
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(`[ZhipuSearchProvider] HTTP ${response.status}: ${errText || response.statusText}`)
    }

    const data = (await response.json()) as {
      choices?: Array<{
        message?: {
          tool_calls?: Array<{
            search_result?: Array<{
              title?: string
              link?: string
              content?: string
              icon?: string
              media?: string
            }>
          }>
        }
      }>
    }

    const searchResults = data.choices?.[0]?.message?.tool_calls?.[0]?.search_result || []

    const results: WebSearchResult[] = searchResults.map((item) => ({
      title: item.title || '',
      url: item.link || '',
      content: item.content || '',
      icon: item.icon,
      sourceInput: query
    }))

    return {
      query,
      providerId: this.config.id,
      results
    }
  }
}
