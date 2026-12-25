import dns from 'node:dns/promises'
import net from 'node:net'
import type { HtmlContentParser, WebFetchExecutionConfig, WebFetchResult, WebSearchProviderConfig } from '../types.js'
import { BaseWebReader } from './base.js'
import { defaultHtmlParser } from './htmlParser.js'

const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const MAX_REDIRECTS = 5

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10))
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true
  const [a, b] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a >= 224) return true
  return false
}

export function isPrivateIp(rawIp: string): boolean {
  const ip = rawIp
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  const version = net.isIP(ip)
  if (version === 4) return isPrivateIpv4(ip)
  if (version === 6) {
    if (ip === '::1' || ip === '::') return true
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true
    if (/^fe[89ab]/i.test(ip)) return true
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)
    if (mapped?.[1]) return isPrivateIpv4(mapped[1])
    return false
  }
  return true
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`非法的 URL：${rawUrl}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`仅允许抓取 http/https 协议地址：${parsed.protocol}`)
  }
  const hostname = parsed.hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new Error(`出于安全策略，禁止抓取本机或内网域名：${hostname}`)
  }
  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error(`出于安全策略，禁止抓取私网或回环地址：${hostname}`)
    }
    return parsed
  }
  let records: Array<{ address: string }>
  try {
    records = await dns.lookup(hostname, { all: true })
  } catch {
    throw new Error(`无法解析目标域名：${hostname}`)
  }
  if (records.length === 0) {
    throw new Error(`无法解析目标域名：${hostname}`)
  }
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new Error(`出于安全策略，目标域名 ${hostname} 解析到了私网或回环地址（${rec.address}），已拦截`)
    }
  }
  return parsed
}

async function readResponseTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const clHeader = response.headers.get('content-length')
  if (clHeader) {
    const expected = Number.parseInt(clHeader, 10)
    if (Number.isFinite(expected) && expected > maxBytes) {
      await response.body?.cancel()
      throw new Error(`响应体过大（${expected} bytes，上限 ${maxBytes} bytes）`)
    }
  }
  if (!response.body) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error(`响应体超过上限（${maxBytes} bytes），已中止读取`)
    }
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel()
          throw new Error(`响应体超过上限（${maxBytes} bytes），已中止读取`)
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}

function isBinaryContentType(contentType: string): boolean {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (!mime) return false
  if (mime.startsWith('image/') || mime.startsWith('video/') || mime.startsWith('audio/')) return true
  return (
    mime === 'application/octet-stream' ||
    mime === 'application/pdf' ||
    mime === 'application/zip' ||
    mime === 'application/gzip' ||
    mime === 'application/x-tar'
  )
}

function isPlainTextOrJsonContentType(contentType: string): 'json' | 'text' | null {
  const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (mime === 'application/json' || mime.endsWith('+json')) return 'json'
  if (mime === 'text/plain' || mime === 'text/markdown' || mime === 'text/csv') return 'text'
  return null
}

/**
 * 本地直抓与正文解析 Reader
 * 抓取目标网页原始 HTML/JSON/纯文本并通过同构解析器提取纯净 Markdown 正文，内置 SSRF 与体积防护。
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
    const maxBytes = execConfig?.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES
    const allowPrivate = Boolean(execConfig?.allowPrivateNetwork)
    const controller = new AbortController()

    const timeoutTimer = setTimeout(() => {
      controller.abort(new Error(`Direct fetch timed out after ${timeoutMs}ms for ${targetUrl}`))
    }, timeoutMs)

    const onAbort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', onAbort)

    try {
      let currentUrl = targetUrl
      let response: Response | undefined

      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        if (!allowPrivate) {
          await assertSafePublicUrl(currentUrl)
        }
        response = await fetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,text/plain;q=0.8,*/*;q=0.5',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
          },
          signal: controller.signal
        })

        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location')
          await response.body?.cancel()
          if (!location) break
          if (hop === MAX_REDIRECTS) {
            throw new Error(`重定向次数超过上限（${MAX_REDIRECTS} 次）：${targetUrl}`)
          }
          currentUrl = new URL(location, currentUrl).toString()
          continue
        }
        break
      }

      if (!response) {
        throw new Error(`Direct fetch failed for ${targetUrl}`)
      }

      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`Direct fetch HTTP error (${response.status}): ${response.statusText}`)
      }

      const contentType = response.headers.get('content-type') ?? ''
      if (isBinaryContentType(contentType)) {
        await response.body?.cancel()
        throw new Error(`不支持直接抓取二进制内容（${contentType.split(';')[0]?.trim()}）：${currentUrl}`)
      }

      const rawText = await readResponseTextWithLimit(response, maxBytes)
      const directKind = isPlainTextOrJsonContentType(contentType)
      if (directKind === 'json') {
        let formatted = rawText.trim()
        try {
          formatted = JSON.stringify(JSON.parse(rawText), null, 2)
        } catch {
          // keep raw
        }
        return {
          title: currentUrl,
          url: currentUrl,
          content: formatted,
          sourceInput: targetUrl
        }
      }
      if (directKind === 'text') {
        const content = rawText.trim()
        if (!content) throw new Error(`网页返回空文本：${currentUrl}`)
        return {
          title: currentUrl,
          url: currentUrl,
          content,
          sourceInput: targetUrl
        }
      }

      const parsed = await this.parser(rawText, currentUrl, { format: execConfig?.format })
      const content = parsed.content?.trim()
      if (!content) {
        throw new Error(`Failed to extract readable content from ${currentUrl}`)
      }

      return {
        title: parsed.title?.trim() || currentUrl,
        url: currentUrl,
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
