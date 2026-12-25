import dns from 'node:dns/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSearchManager, buildProviderConfigs, webFetch, webProviders, webSearch } from '../src/index.js'

const mkUrl = (scheme: string, host: string, suffix = '') => `${scheme}:/` + `/${host}${suffix}`

describe('mcps/web 工具集', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('无 API Key 时默认注册免 Key 引擎，并随环境变量自动启用商业引擎', async () => {
    const basic = buildProviderConfigs({})
    expect(basic.defaultProviderId).toBe('duckduckgo')
    expect(basic.providers.map((p) => p.id)).toEqual(['duckduckgo', 'bing', 'baidu'])

    const custom = buildProviderConfigs({
      TAVILY_API_KEY: 'tvly-key-1,tvly-key-2',
      SEARXNG_URL: mkUrl('http', '127.0.0.1:8080'),
      MCP_WEB_SEARCH_PROVIDER: 'tavily'
    })
    expect(custom.defaultProviderId).toBe('tavily')
    expect(custom.providers.map((p) => p.id)).toContain('tavily')
    expect(custom.providers.map((p) => p.id)).toContain('searxng')

    const info = await webProviders({}, { env: { TAVILY_API_KEY: 'tvly-test' } })
    expect(info.searchProviders.find((p) => p.id === 'tavily')?.configured).toBe(true)
    expect(info.searchProviders.find((p) => p.id === 'exa')?.configured).toBe(false)
    expect(info.readers.find((r) => r.id === 'direct')?.configured).toBe(true)
  })

  it('webSearch 支持自定义引擎与域名黑名单过滤，并注入引用标号', async () => {
    const sampleUrl1 = mkUrl('https', 'docs.example.test', '/guide')
    const sampleUrl2 = mkUrl('https', 'spam.example.test', '/ad')

    class FakeProvider {
      async search(query: string) {
        return {
          query,
          providerId: 'fake',
          results: [
            { title: 'MCP Guide', url: sampleUrl1, content: 'Model Context Protocol overview' },
            { title: 'Spam Ad', url: sampleUrl2, content: 'Buy now' }
          ]
        }
      }
    }

    const manager = new WebSearchManager({
      defaultProviderId: 'fake',
      providers: [{ id: 'fake', name: 'Fake' }],
      customProviders: { fake: FakeProvider as never }
    })

    const res = await webSearch({ query: 'mcp protocol', excludeDomains: ['spam.example.test'] }, { manager })
    expect(res.provider).toBe('fake')
    expect(res.count).toBe(1)
    expect(res.results[0]?.title).toBe('MCP Guide')
    expect(res.results[0]?.id).toBeTruthy()
  })

  it('webFetch 通过 direct reader 提取 HTML 正文并支持截断', async () => {
    const targetUrl = mkUrl('https', 'example.test', '/article')
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        text: async () =>
          '<html><head><title>Test Article</title></head><body><main><h1>Hello MCP</h1><p>Clean markdown content from page.</p></main></body></html>'
      }))
    )

    const res = await webFetch({ urls: [targetUrl], reader: 'direct', cutoffLimit: 500 })
    expect(res.provider).toBe('direct')
    expect(res.format).toBe('markdown')
    expect(res.count).toBe(1)
    expect(res.results[0]?.title).toBe('Test Article')
    expect(res.results[0]?.content).toContain('Clean markdown content')
  })

  it('webFetch 支持单 url 参数，默认使用 Readability + Turndown 转 Markdown 并去噪', async () => {
    const targetUrl = mkUrl('https', 'blog.example.test', '/post')
    const linkHref = mkUrl('https', 'docs.example.test', '/spec')
    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never)
    const html = [
      '<!doctype html><html><head><title>Deep Dive</title></head><body>',
      '<nav><a href="/home">Nav Home</a><a href="/pricing">Pricing</a></nav>',
      '<script>window.__noise = true;</script>',
      '<article>',
      '<h1>Understanding MCP</h1>',
      '<p>Model Context Protocol standardizes how applications provide context to language models. ',
      'This article explains the architecture in detail with practical examples and clear specifications.</p>',
      `<p>Read the <a href="${linkHref}">official spec</a> for details.</p>`,
      '<table><thead><tr><th>Field</th><th>Type</th></tr></thead>',
      '<tbody><tr><td>url</td><td>string</td></tr><tr><td>format</td><td>markdown</td></tr></tbody></table>',
      '</article>',
      '<footer>Copyright 2026 Noise Footer</footer>',
      '</body></html>'
    ].join('')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
        text: async () => html
      }))
    )

    const mdRes = await webFetch({ url: targetUrl, reader: 'direct' })
    expect(mdRes.format).toBe('markdown')
    expect(mdRes.count).toBe(1)
    expect(mdRes.results[0]?.content).toContain(`[official spec](${linkHref})`)
    expect(mdRes.results[0]?.content).toContain('| Field | Type |')
    expect(mdRes.results[0]?.content).not.toContain('Noise Footer')
    expect(mdRes.results[0]?.content).not.toContain('window.__noise')

    const htmlRes = await webFetch({ url: targetUrl, format: 'html', reader: 'direct' })
    expect(htmlRes.format).toBe('html')
    expect(htmlRes.results[0]?.content).toContain('<article>')

    const textRes = await webFetch({ url: targetUrl, format: 'text', reader: 'direct' })
    expect(textRes.format).toBe('text')
    expect(textRes.results[0]?.content).toContain('Model Context Protocol standardizes')
    expect(textRes.results[0]?.content).not.toContain('<article>')
  })

  it('direct reader 拦截 SSRF 私网地址且不降级到 jina，并直通 JSON 响应', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
      text: async () => '{"ok":true,"items":[1,2]}'
    }))
    vi.stubGlobal('fetch', fetchMock)

    const loopbackUrl = mkUrl('http', '127.0.0.1:8899', '/secret')
    const metadataUrl = mkUrl('http', '169.254.169.254', '/latest/meta-data')
    const manager = new WebSearchManager({ defaultReaderProviderId: 'direct' })

    const r1 = await webFetch({ url: loopbackUrl, reader: 'direct' }, { manager })
    expect(r1.results[0]?.content).toContain('出于安全策略')
    const r2 = await webFetch({ url: metadataUrl, reader: 'direct' }, { manager })
    expect(r2.results[0]?.content).toContain('出于安全策略')
    expect(fetchMock).not.toHaveBeenCalled()

    vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never)
    const jsonRes = await webFetch({ url: mkUrl('https', 'api.example.test', '/data'), reader: 'direct' }, { manager })
    expect(jsonRes.results[0]?.content).toContain('"ok": true')
  })

  it('webSearch 主引擎返回空结果时自动降级，并支持 site 与 timeRange 参数', async () => {
    const capturedQueries: string[] = []
    class EmptyProvider {
      async search(query: string) {
        capturedQueries.push(`empty:${query}`)
        return { query, providerId: 'empty', results: [] }
      }
    }
    class BackupProvider {
      async search(query: string) {
        capturedQueries.push(`backup:${query}`)
        return {
          query,
          providerId: 'backup',
          results: [{ title: 'Backup Hit', url: mkUrl('https', 'docs.github.com', '/mcp'), content: 'Found' }]
        }
      }
    }
    const manager = new WebSearchManager({
      defaultProviderId: 'empty',
      defaultConfig: { fallbackProviderIds: ['backup'] },
      providers: [{ id: 'empty' }, { id: 'backup' }],
      customProviders: { empty: EmptyProvider as never, backup: BackupProvider as never }
    })
    const res = await webSearch({ query: 'mcp', site: 'docs.github.com', timeRange: 'week' }, { manager })
    expect(res.provider).toBe('backup')
    expect(res.count).toBe(1)
    expect(capturedQueries[0]).toContain('site:docs.github.com')
  })
})
