import { z } from 'zod'
import { webFetch, webProviders, webSearch } from './actions.js'

export const webSearchSchema = {
  name: 'web_search',
  description: '联网搜索实时信息与网页资料（支持 DuckDuckGo / Bing / Baidu 免 Key 检索及多引擎自动降级）',
  operation: 'read',
  shape: {
    query: z.string().min(1).describe('搜索关键词或查询语句'),
    provider: z
      .string()
      .optional()
      .describe(
        '指定搜索引擎（如 duckduckgo / bing / baidu / searxng / tavily / google / exa / jina / bocha / zhipu）'
      ),
    maxResults: z.number().int().min(1).max(20).optional().describe('返回结果条数，默认 6'),
    excludeDomains: z.array(z.string().min(1)).optional().describe('排除的域名黑名单列表'),
    cutoffLimit: z.number().int().min(200).max(50000).optional().describe('结果总文本截断上限（字符数）')
  }
} as const

export const webFetchSchema = {
  name: 'web_fetch',
  description:
    '抓取单个或多个网页 URL 并提取正文（默认返回经 Readability + Turndown 转换的 Markdown，支持 html / text）',
  operation: 'read',
  shape: {
    url: z.string().min(1).optional().describe('要抓取的单个网页 URL（与 urls 二选一）'),
    urls: z
      .array(z.string().min(1))
      .min(1)
      .max(10)
      .optional()
      .describe('要批量抓取的网页 URL 列表（最多 10 个，与 url 二选一）'),
    format: z
      .enum(['markdown', 'html', 'text'])
      .optional()
      .describe('输出格式：markdown（默认，Readability + Turndown 提取）、html（原始 HTML）、text（纯文本）'),
    reader: z.enum(['direct', 'jina']).optional().describe('正文提取引擎，默认 direct'),
    cutoffLimit: z.number().int().min(200).max(50000).optional().describe('单页正文截断上限（字符数），默认 8000'),
    excludeDomains: z.array(z.string().min(1)).optional().describe('排除的域名黑名单列表'),
    useChinaMirror: z.boolean().optional().describe('使用 Jina 时是否启用国内镜像')
  }
} as const

export const webProvidersSchema = {
  name: 'web_providers',
  description: '查看当前可用和已配置的联网搜索引擎及网页抓取驱动',
  operation: 'read',
  shape: {}
} as const

export const webToolsSchema = [webSearchSchema, webFetchSchema, webProvidersSchema] as const

export const webToolMap = {
  web_search: { schema: webSearchSchema, handler: webSearch },
  web_fetch: { schema: webFetchSchema, handler: webFetch },
  web_providers: { schema: webProvidersSchema, handler: webProviders }
} as const

export const toolsSchema = webToolsSchema
export const toolMap = webToolMap
