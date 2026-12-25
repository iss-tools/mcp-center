/**
 * 搜索引擎与网页抓取服务商类型
 */
export type WebSearchProviderType =
  'tavily' | 'searxng' | 'bocha' | 'zhipu' | 'exa' | 'jina' | 'fetch' | 'direct' | (string & {})

/**
 * 单条网页搜索/抓取结果项
 */
export interface WebSearchResult {
  /** 网页标题 */
  title: string
  /** 网页原始链接 */
  url: string
  /** 网页正文或摘要内容 */
  content: string
  /** 唯一引用标号 (如 [cite:c1-0]) */
  id?: string
  /** 网站图标链接 (Favicon) */
  icon?: string
  /** 发布时间 */
  publishedDate?: string
  /** 作者或来源信息 */
  byline?: string
  /** 匹配相关度得分 */
  score?: number
  /** 触发此结果的原始检索词或 URL */
  sourceInput?: string
}

/**
 * 网页内容抓取结果项 (兼容 WebSearchResult)
 */
export type WebFetchResult = WebSearchResult

/**
 * 网页搜索结果响应包
 */
export interface WebSearchResponse {
  /** 搜索检索词 */
  query: string
  /** 最终命中的服务商标识 */
  providerId: string
  /** 参与执行的所有服务商标识列表 (若触发降级回退) */
  providerIds?: string[]
  /** 搜索结果列表 */
  results: WebSearchResult[]
}

/**
 * 网页正文抓取响应包
 */
export interface WebFetchResponse {
  /** 最终命中的抓取服务商标识 */
  providerId: string
  /** 参与执行的所有服务商标识列表 (若触发降级回退) */
  providerIds?: string[]
  /** 请求抓取的 URL 列表 */
  urls: string[]
  /** 正文抓取结果列表 */
  results: WebFetchResult[]
}

/**
 * 搜索/抓取服务商配置
 */
export interface WebSearchProviderConfig {
  /** 服务商标识 (如 tavily, searxng, bocha, zhipu, exa, jina, direct 等) */
  id: WebSearchProviderType
  /** 服务商显示名称 */
  name?: string
  /** API 密钥，支持配置单个密钥或多个密钥（自动轮询轮转以防限流） */
  apiKey?: string | string[]
  /** API 请求地址 (如 SearXNG 等自建服务地址，或 Jina 自定义/国内镜像 host) */
  apiHost?: string
  /** 自定义额外参数 */
  options?: Record<string, unknown>
}

/**
 * 搜索执行运行时选项
 */
export interface WebSearchExecutionConfig {
  /** 返回的最大搜索结果条数，默认 5 */
  maxResults?: number
  /** 排除的域名黑名单列表 (如 ['spam.com', 'ad.org']) */
  excludeDomains?: string[]
  /** 限定搜索域名（单个或多个，如 'github.com' 或 ['docs.python.org', 'pypi.org']） */
  site?: string | string[]
  /** 时间范围过滤 */
  timeRange?: 'day' | 'week' | 'month' | 'year'
  /** 结果文本截断上限 (字符数)，超出将被截断 */
  cutoffLimit?: number
  /** 自定义降级备用服务商标识列表 */
  fallbackProviderIds?: WebSearchProviderType[]
  /** 请求超时时间 (毫秒)，默认 15000ms */
  timeoutMs?: number
}

/**
 * 网页抓取返回格式
 */
export type WebFetchFormat = 'markdown' | 'html' | 'text'

/**
 * 网页正文抓取执行选项
 */
export interface WebFetchExecutionConfig {
  /** 返回格式：markdown（默认）、html、text */
  format?: WebFetchFormat
  /** 排除的域名黑名单列表 (如 ['spam.com', 'ad.org']) */
  excludeDomains?: string[]
  /** 正文文本截断上限 (字符数)，默认 4000 */
  cutoffLimit?: number
  /** 自定义降级备用抓取服务商标识列表 */
  fallbackProviderIds?: WebSearchProviderType[]
  /** 请求超时时间 (毫秒)，默认 20000ms */
  timeoutMs?: number
  /** 单页最大响应体字节数（默认 5MB），防止大文件撑爆内存 */
  maxResponseBytes?: number
  /** 是否允许访问内网/回环地址（默认 false，防 SSRF） */
  allowPrivateNetwork?: boolean
  /** 是否使用国内 Jina 镜像加速 (https://r.jinaai.cn) */
  useChinaMirror?: boolean
}

/**
 * 自定义 HTML 正文解析器契约
 */
export type HtmlContentParser = (
  html: string,
  url: string,
  options?: { format?: WebFetchFormat }
) =>
  Promise<{ title?: string; content: string; byline?: string }> | { title?: string; content: string; byline?: string }

/**
 * 异常结构体
 */
export interface WebLookupError {
  error: string
  retryable?: boolean
  terminal?: boolean
  code?: string
}

export type WebLookupResult = WebSearchResult[] | WebLookupError
