import type { WebFetchExecutionConfig, WebFetchResult } from '../types.js'
import { BaseWebReader } from './base.js'

export const JINA_GLOBAL_READER_HOST = 'https://r.jina.ai'
export const JINA_CHINA_READER_HOST = 'https://r.jinaai.cn'

/**
 * Jina Reader 网页正文抓取 Provider
 * 基于 r.jina.ai / r.jinaai.cn 服务，将任意 URL 转化为高质量 LLM Markdown 正文
 */
export class JinaReader extends BaseWebReader {
  async readUrl(url: string, execConfig?: WebFetchExecutionConfig, signal?: AbortSignal): Promise<WebFetchResult> {
    const primaryHost = this.resolvePreferredHost(execConfig?.useChinaMirror)
    const fallbackHost = primaryHost === JINA_GLOBAL_READER_HOST ? JINA_CHINA_READER_HOST : JINA_GLOBAL_READER_HOST

    try {
      return await this.fetchFromHost(primaryHost, url, execConfig, signal)
    } catch (error) {
      if (signal?.aborted) throw error
      // 尝试对端备用 Host 重试 (Global <-> China)
      return await this.fetchFromHost(fallbackHost, url, execConfig, signal)
    }
  }

  private resolvePreferredHost(useChinaMirror?: boolean): string {
    if (this.config.apiHost) {
      return this.config.apiHost.trim().replace(/\/+$/, '')
    }
    return useChinaMirror ? JINA_CHINA_READER_HOST : JINA_GLOBAL_READER_HOST
  }

  private async fetchFromHost(
    host: string,
    targetUrl: string,
    execConfig?: WebFetchExecutionConfig,
    signal?: AbortSignal
  ): Promise<WebFetchResult> {
    const apiKey = this.resolveApiKey()
    const timeoutMs = execConfig?.timeoutMs ?? 20000
    const controller = new AbortController()

    const timeoutTimer = setTimeout(() => {
      controller.abort(new Error(`Jina Reader fetch timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    const onAbort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', onAbort)

    const endpoint = `${host}/${targetUrl.trim()}`
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Retain-Images': 'none',
      'User-Agent': 'workbench-web-reader/1.0'
    }

    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`
    }

    try {
      const response = await fetch(endpoint, {
        method: 'GET',
        headers,
        signal: controller.signal
      })

      if (!response.ok) {
        throw new Error(`Jina Reader error (${response.status}): ${response.statusText}`)
      }

      const text = await response.text()
      let title = targetUrl
      let content = text
      let finalUrl = targetUrl

      try {
        const json = JSON.parse(text)
        const data = json.data || json
        title = data.title || targetUrl
        content = data.content || data.text || ''
        finalUrl = data.url || targetUrl
      } catch {
        // 若服务端返回非 JSON，直接将原始文本视为 markdown 正文
        content = text
      }

      if (!content || !content.trim()) {
        throw new Error(`Jina Reader returned empty content for ${targetUrl}`)
      }

      return {
        title: title.trim() || targetUrl,
        url: finalUrl,
        content: content.trim(),
        sourceInput: targetUrl
      }
    } finally {
      clearTimeout(timeoutTimer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
}
