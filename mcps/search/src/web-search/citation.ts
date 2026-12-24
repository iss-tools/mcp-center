import type { WebSearchResponse, WebSearchResult } from './types.js'

let prefixCounter = 0

/**
 * 生成每次搜索对话唯一的引用前缀标识
 */
export function newCitePrefix(tag: string = 'c'): string {
  prefixCounter = (prefixCounter + 1) % 10000
  return `${tag}${Date.now().toString(36).slice(-3)}${prefixCounter}`
}

/**
 * 组装单项引用 ID，如 c1a-0 或 f1a-0
 */
export function citeId(prefix: string, index: number): string {
  return `${prefix}-${index}`
}

/**
 * 将结果列表注入结构化 [cite:id] 标号
 */
export function attachWebSearchCitations(results: WebSearchResult[], tag: string = 'c'): WebSearchResult[] {
  const prefix = newCitePrefix(tag)
  return results.map((result, index) => ({
    ...result,
    id: citeId(prefix, index)
  }))
}

/**
 * 将搜索结果响应包列表注入结构化 [cite:id] 标号
 */
export function mapResponseWithCitations(
  response: WebSearchResponse,
  prefix: string = newCitePrefix()
): WebSearchResult[] {
  return response.results.map((result, index) => ({
    ...result,
    id: citeId(prefix, index)
  }))
}

/**
 * 从模型生成的 Markdown 文本中提取所引用的 [cite:id] 列表
 */
export function extractCitations(text: string): string[] {
  const matches = text.match(/\[cite:([a-zA-Z0-9_-]+)\]/g)
  if (!matches) return []
  return Array.from(new Set(matches.map((m) => m.slice(6, -1))))
}
