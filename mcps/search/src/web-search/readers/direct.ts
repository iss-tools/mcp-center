import type { HtmlContentParser, WebFetchExecutionConfig, WebFetchResult, WebSearchProviderConfig } from '../types.js'
import { BaseWebReader } from './base.js'
import { defaultHtmlParser } from './htmlParser.js'

/**
 * 本地直抓与正文解析 Reader
 * 抓取目标网页原始 HTML 并通过同构解析器提取纯净 Markdown 正文
 */
export class DirectReader extends BaseWebReader {
  private readonly parser: HtmlContentParser

  constructor(config: WebSearchProviderConfig = { id: 'direct' }, customParser?: HtmlContentParser) {
    super(config)
    this.parser = customParser || defaultHtmlParser
  }

  async readUrl(url: string, execConfig?: WebFetchExecutionConfig, signal?: AbortSignal): Promise<WebFetchResult> {
    const targetUrl = url.trim()
    const timeoutMs = execConfig?.timeoutMs ?? 20000
    const controller = new AbortController()

    const timeoutTimer = setTimeout(() => {
      controller.abort(new Error(`Direct fetch timed out after ${timeoutMs}ms for ${targetUrl}`))
    }, timeoutMs)

    const onAbort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', onAbort)

    try {
      const response = await fetch(targetUrl, {
        method: 'GET',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
        },
        signal: controller.signal
      })

      if (!response.ok) {
        throw new Error(`Direct fetch HTTP error (${response.status}): ${response.statusText}`)
      }

      const html = await response.text()
      const parsed = await this.parser(html, targetUrl, { format: execConfig?.format })

      const content = parsed.content?.trim()
      if (!content) {
        throw new Error(`Failed to extract readable content from ${targetUrl}`)
      }

      return {
        title: parsed.title?.trim() || targetUrl,
        url: targetUrl,
        content,
        byline: parsed.byline,
        sourceInput: targetUrl
      }
    } finally {
      clearTimeout(timeoutTimer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
}
