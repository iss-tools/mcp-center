import { describe, expect, it } from 'vitest'
import { createToolSearchIndex, tokenize } from '../src/lib/tool-search'
import type { CatalogTool } from '../src/types'

const SAMPLE_TOOLS: CatalogTool[] = [
  {
    serverId: 'chrome',
    serverName: 'Chrome DevTools',
    tool: 'list_pages',
    qualified: 'chrome__list_pages',
    description: 'Get a list of pages open in the browser.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    serverId: 'chrome',
    serverName: 'Chrome DevTools',
    tool: 'close_page',
    qualified: 'chrome__close_page',
    description: 'Closes the page by its index. The last open page cannot be closed.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: {
          type: 'number',
          description: 'The ID of the page to close. Call list_pages to list pages.'
        }
      }
    }
  },
  {
    serverId: 'chrome',
    serverName: 'Chrome DevTools',
    tool: 'take_screenshot',
    qualified: 'chrome__take_screenshot',
    description: 'Take a screenshot of the current page or element.',
    inputSchema: {
      type: 'object',
      properties: {
        fullPage: {
          type: 'boolean',
          description: 'Whether to capture the full scrollable page.'
        }
      }
    }
  }
]

const ZH_TRANSLATIONS: Record<string, string> = {
  'Get a list of pages open in the browser.': '获取浏览器中打开的页面列表。',
  'Closes the page by its index. The last open page cannot be closed.': '按索引关闭页面。最后一个打开的页面无法关闭。',
  'The ID of the page to close. Call list_pages to list pages.': '要关闭的页面 ID。调用 list_pages 获取页面列表。',
  'Take a screenshot of the current page or element.': '对当前页面或元素进行截图。',
  'Whether to capture the full scrollable page.': '是否截取整个可滚动页面。'
}

describe('tool-search (BM25)', () => {
  it('tokenizes camelCase, snake_case, and CJK unigrams/bigrams', () => {
    expect(tokenize('close_page pageId')).toEqual(['close', 'page', 'page', 'id'])
    expect(tokenize('关闭页面')).toEqual(['关', '关闭', '闭', '闭页', '页', '页面', '面'])
  })

  it('returns original order for empty query', () => {
    const index = createToolSearchIndex(SAMPLE_TOOLS)
    expect(index.search('   ').map((t) => t.tool)).toEqual(['list_pages', 'close_page', 'take_screenshot'])
  })

  it('supports multi-word out-of-order queries and ranks exact matches first', () => {
    const index = createToolSearchIndex(SAMPLE_TOOLS)
    const results = index.search('index close')
    expect(results[0]?.tool).toBe('close_page')
  })

  it('supports bilingual Chinese queries via translated descriptions', () => {
    const index = createToolSearchIndex(SAMPLE_TOOLS, (raw) => (raw ? (ZH_TRANSLATIONS[raw] ?? null) : null))
    const results = index.search('关闭 页面')
    expect(results[0]?.tool).toBe('close_page')

    const screenshot = index.search('截图')
    expect(screenshot.map((t) => t.tool)).toEqual(['take_screenshot'])
  })

  it('matches by parameter names and parameter descriptions', () => {
    const index = createToolSearchIndex(SAMPLE_TOOLS, (raw) => (raw ? (ZH_TRANSLATIONS[raw] ?? null) : null))
    expect(index.search('fullPage')[0]?.tool).toBe('take_screenshot')
    expect(index.search('可滚动')[0]?.tool).toBe('take_screenshot')
  })

  it('supports partial ASCII prefix while typing', () => {
    const index = createToolSearchIndex(SAMPLE_TOOLS)
    expect(index.search('screensh')[0]?.tool).toBe('take_screenshot')
    expect(index.search('clos')[0]?.tool).toBe('close_page')
  })
})
