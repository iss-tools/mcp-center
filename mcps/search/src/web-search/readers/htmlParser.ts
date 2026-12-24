import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import type { HtmlContentParser, WebFetchFormat } from '../types.js'

/**
 * HTML 实体转义解码
 */
export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCharCode(parseInt(dec, 10))
      } catch {
        return ''
      }
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCharCode(parseInt(hex, 16))
      } catch {
        return ''
      }
    })
}

/**
 * 从 HTML 中提取网页标题
 */
export function extractHtmlTitle(html: string): string {
  const ogMatch = html.match(/<meta\s+(?:property|name)=["'](?:og:title|twitter:title)["']\s+content=["']([^"']+)["']/i)
  if (ogMatch?.[1]) {
    return decodeHtmlEntities(ogMatch[1].trim())
  }

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  if (titleMatch?.[1]) {
    return decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, '').trim())
  }

  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)
  if (h1Match?.[1]) {
    return decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, '').trim())
  }

  return ''
}

function createTurndown(): TurndownService {
  const service = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    strongDelimiter: '**'
  })
  service.use(gfm)
  service.remove(['script', 'style', 'noscript', 'iframe', 'canvas'])
  service.remove((node) => node.nodeName.toLowerCase() === 'svg')
  return service
}

const turndown = createTurndown()

const NOISE_SELECTOR = 'script, style, noscript, svg, canvas, iframe, nav, footer, header, aside, form'

function cleanMarkdown(md: string): string {
  return md
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function cleanPlainText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function parseWithReadability(
  html: string,
  url: string,
  format: WebFetchFormat
): { title?: string; content: string; byline?: string } {
  const fallbackTitle = extractHtmlTitle(html) || url

  if (format === 'html') {
    return {
      title: fallbackTitle,
      content: html.trim()
    }
  }

  const { document } = parseHTML(html)
  const docTitle = document.title?.trim() || fallbackTitle

  const article = new Readability(document as unknown as Document).parse()

  if (format === 'text') {
    if (article?.textContent?.trim()) {
      return {
        title: article.title?.trim() || docTitle,
        content: cleanPlainText(article.textContent),
        byline: article.byline?.trim() || undefined
      }
    }
    const { document: fallbackDoc } = parseHTML(html)
    for (const node of fallbackDoc.querySelectorAll(NOISE_SELECTOR)) {
      node.remove()
    }
    const bodyText = fallbackDoc.body?.textContent ?? fallbackDoc.documentElement?.textContent ?? ''
    return {
      title: docTitle,
      content: cleanPlainText(bodyText)
    }
  }

  if (article?.content?.trim()) {
    const markdown = cleanMarkdown(turndown.turndown(article.content))
    if (markdown) {
      return {
        title: article.title?.trim() || docTitle,
        content: markdown,
        byline: article.byline?.trim() || undefined
      }
    }
  }

  const { document: fallbackDoc } = parseHTML(html)
  for (const node of fallbackDoc.querySelectorAll(NOISE_SELECTOR)) {
    node.remove()
  }
  const container =
    fallbackDoc.querySelector('article') ||
    fallbackDoc.querySelector('main') ||
    fallbackDoc.body ||
    fallbackDoc.documentElement
  const fallbackHtml = container?.innerHTML ?? html

  return {
    title: docTitle,
    content: cleanMarkdown(turndown.turndown(fallbackHtml))
  }
}

/**
 * 基于 linkedom + @mozilla/readability + turndown 的网页正文解析器。
 * 支持 markdown（默认）、html、text 三种输出格式，并在非文章页或异常 DOM 时自动降级。
 */
export const defaultHtmlParser: HtmlContentParser = (html: string, url: string, options) => {
  const format: WebFetchFormat = options?.format ?? 'markdown'
  try {
    return parseWithReadability(html, url, format)
  } catch {
    const title = extractHtmlTitle(html) || url
    if (format === 'html') return { title, content: html.trim() }
    const plain = cleanPlainText(
      decodeHtmlEntities(
        html
          .replace(/<script[\s\S]*?<\/script>/gi, '')
          .replace(/<style[\s\S]*?<\/style>/gi, '')
          .replace(/<[^>]+>/g, ' ')
      )
    )
    return { title, content: plain }
  }
}
