import type { WebSearchResponse, WebSearchResult } from './types.js'

export function extractHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase()
  } catch {
    return ''
  }
}

export function matchesDomainPattern(hostname: string, domainPattern: string): boolean {
  const normalizedPattern = domainPattern.toLowerCase().trim().replace(/^\*\./, '')
  if (!normalizedPattern) return false
  return hostname === normalizedPattern || hostname.endsWith(`.${normalizedPattern}`)
}

/**
 * 判断指定 URL 是否命中域名黑名单
 */
export function isUrlInBlacklist(rawUrl: string, excludeDomains?: string[]): boolean {
  if (!excludeDomains || excludeDomains.length === 0) {
    return false
  }
  const host = extractHostname(rawUrl)
  if (!host) return false
  return excludeDomains.some((pattern) => matchesDomainPattern(host, pattern))
}

/**
 * 根据域名黑名单过滤搜索结果
 */
export function filterWebSearchResponseWithBlacklist(
  response: WebSearchResponse,
  excludeDomains?: string[]
): WebSearchResponse {
  if (!excludeDomains || excludeDomains.length === 0) {
    return response
  }

  const filteredResults = response.results.filter((item: WebSearchResult) => {
    return !isUrlInBlacklist(item.url, excludeDomains)
  })

  return {
    ...response,
    results: filteredResults
  }
}
