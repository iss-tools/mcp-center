import { BaseWebSearchProvider } from './base.js'
import type { WebSearchExecutionConfig, WebSearchResponse, WebSearchResult } from '../types.js'

/**
 * Exa 搜索引擎驱动 (双模：官方 REST API 与 官方公开 MCP 免 Key 模式)
 * - 模式 1 (MCP 模式，免 API Key)：调用 Exa 官方公开 MCP 端点 https://mcp.exa.ai/mcp
 * - 模式 2 (REST API 模式)：配置了商业 API Key 时调用官方 https://api.exa.ai/search
 */
export class ExaSearchProvider extends BaseWebSearchProvider {
  async search(query: string, execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse> {
    const apiKey = this.resolveApiKey()
    const isMcpPreferred = this.config.id === 'exa-mcp' || this.config.options?.mode === 'mcp' || !apiKey

    // 1. 若无 API Key 或显式指定 MCP 模式，走 Exa 官方公开 MCP 服务 (免 API Key)
    if (isMcpPreferred) {
      return this.searchViaMcp(query, apiKey, execConfig, signal)
    }

    // 2. 配置了商业 API Key 且走 REST 模式
    return this.searchViaRestApi(query, apiKey, execConfig, signal)
  }

  /**
   * Exa 官方公开 MCP 端点搜索 (无需 API Key)
   */
  private async searchViaMcp(
    query: string,
    apiKey: string | undefined,
    execConfig: WebSearchExecutionConfig,
    signal?: AbortSignal
  ): Promise<WebSearchResponse> {
    const maxResults = execConfig.maxResults ?? 5
    const defaultMcpHost = 'https://mcp.exa.ai/mcp'
    const mcpUrl = this.config.apiHost || defaultMcpHost

    const headers: Record<string, string> = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json'
    }

    if (apiKey) {
      headers['x-api-key'] = apiKey
    }

    const requestBody = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'web_search_exa',
        arguments: {
          query,
          type: 'auto',
          numResults: maxResults,
          livecrawl: 'fallback'
        }
      }
    }

    const response = await fetch(mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      signal
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(`[ExaSearchProvider MCP] HTTP ${response.status}: ${errText || response.statusText}`)
    }

    const responseText = await response.text()
    const results = this.parseMcpResponse(responseText, query, maxResults)

    return {
      query,
      providerId: this.config.id,
      results
    }
  }

  /**
   * 解析 Exa MCP 响应文本 (兼容标准 JSON-RPC 与 SSE 格式)
   */
  public parseMcpResponse(responseText: string, query: string, maxResults: number): WebSearchResult[] {
    const payloadTexts: string[] = []

    // 处理 SSE (Server-Sent Events)
    for (const line of responseText.split('\n')) {
      if (!line.startsWith('data: ')) continue
      const payload = line.slice(6).trim()
      if (!payload || payload === '[DONE]') continue

      try {
        const text = this.extractTextFromMcpJson(payload)
        if (text) payloadTexts.push(text)
      } catch {
        // ignore malformed SSE line
      }
    }

    // 处理直接返回的 JSON
    if (payloadTexts.length === 0) {
      try {
        const text = this.extractTextFromMcpJson(responseText)
        if (text) payloadTexts.push(text)
      } catch {
        // ignore
      }
    }

    // 兜底直接是纯文本块
    if (payloadTexts.length === 0 && responseText.includes('Title:')) {
      payloadTexts.push(responseText)
    }

    if (payloadTexts.length === 0) {
      return []
    }

    // 解析 "Title: ...\nURL: ...\nText: ..." 格式的文本块
    const fullText = payloadTexts.join('\n\n')
    return this.parseTextChunk(fullText, query, maxResults)
  }

  private extractTextFromMcpJson(rawJson: string): string | null {
    try {
      const parsed = JSON.parse(rawJson)
      const contentList = parsed?.result?.content
      if (Array.isArray(contentList)) {
        return contentList
          .map((item: any) => (item?.type === 'text' ? item.text : ''))
          .filter(Boolean)
          .join('\n\n')
      }
    } catch {
      return null
    }
    return null
  }

  /**
   * 解析块状文本提取 Title, URL, Text
   */
  private parseTextChunk(raw: string, query: string, maxResults: number): WebSearchResult[] {
    const results: WebSearchResult[] = []
    const chunks = raw.split(/\n\s*\n/)

    for (const chunk of chunks) {
      if (results.length >= maxResults) break

      const lines = chunk.split('\n')
      let title = ''
      let url = ''
      const textLines: string[] = []
      let inText = false

      for (const line of lines) {
        if (line.startsWith('Title:')) {
          title = line.replace(/^Title:\s*/, '').trim()
        } else if (line.startsWith('URL:')) {
          url = line.replace(/^URL:\s*/, '').trim()
        } else if (line.startsWith('Text:')) {
          inText = true
          textLines.push(line.replace(/^Text:\s*/, '').trim())
        } else if (inText) {
          textLines.push(line)
        }
      }

      if (title || url || textLines.length > 0) {
        results.push({
          title: title || 'Exa MCP Search Result',
          url: url || '',
          content: textLines.join('\n').trim() || title,
          sourceInput: query
        })
      }
    }

    return results
  }

  /**
   * 官方 REST API 模式 (需 API Key)
   */
  private async searchViaRestApi(
    query: string,
    apiKey: string,
    execConfig: WebSearchExecutionConfig,
    signal?: AbortSignal
  ): Promise<WebSearchResponse> {
    const url = this.resolveApiUrl('https://api.exa.ai', '/search')
    const maxResults = execConfig.maxResults ?? 5

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey
      },
      body: JSON.stringify({
        query,
        numResults: maxResults,
        useAutoprompt: true,
        contents: {
          text: {
            maxCharacters: 1500
          }
        }
      }),
      signal
    })

    if (!response.ok) {
      const errText = await response.text().catch(() => '')
      throw new Error(`[ExaSearchProvider REST] HTTP ${response.status}: ${errText || response.statusText}`)
    }

    const data = (await response.json()) as {
      results?: Array<{
        title?: string
        url?: string
        text?: string
        publishedDate?: string
        score?: number
      }>
    }

    const results: WebSearchResult[] = (data.results || []).map((item) => ({
      title: item.title || '',
      url: item.url || '',
      content: item.text || '',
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
