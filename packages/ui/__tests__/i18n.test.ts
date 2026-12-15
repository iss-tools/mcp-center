import { describe, expect, it } from 'vitest'
import { LOCALES, detectBrowserLocale } from '../src/i18n/locales'
import { en, loadLocaleMessages, type MessageKey } from '../src/i18n/messages'
import { zhCN } from '../src/i18n/zh-CN'

function extractPlaceholders(text: string): string[] {
  return [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort()
}

describe('i18n 语言列表、完整词典与自动检测', () => {
  it('包含全部 16 种受支持语言，且每种语言覆盖 100% 词条并保持占位符一致', async () => {
    expect(LOCALES).toHaveLength(16)
    expect(LOCALES.map((item) => item.code)).toEqual([
      'zh-CN',
      'en',
      'ko',
      'ja',
      'fr',
      'ru',
      'de',
      'id',
      'tl',
      'sq',
      'tr',
      'my',
      'th',
      'vi',
      'pl',
      'pt'
    ])

    const expectedKeys = Object.keys(zhCN) as MessageKey[]
    expect(expectedKeys.length).toBeGreaterThan(700)

    for (const item of LOCALES) {
      const dict = await loadLocaleMessages(item.code)
      const keys = Object.keys(dict)
      expect(keys.length, `${item.code} 词条数应与 zh-CN 一致`).toBe(expectedKeys.length)

      for (const key of expectedKeys) {
        const value = dict[key]
        expect(typeof value, `${item.code}[${key}] 应为字符串`).toBe('string')
        expect(value.trim().length, `${item.code}[${key}] 不能为空`).toBeGreaterThan(0)

        const expectedPlaceholders = extractPlaceholders(en[key])
        const actualPlaceholders = extractPlaceholders(value)
        expect(actualPlaceholders, `${item.code}[${key}] 占位符应与英文一致`).toEqual(expectedPlaceholders)
      }
    }
  })

  it('根据浏览器语言自动匹配精确项、前缀项及兜底项', () => {
    expect(detectBrowserLocale(['zh-CN'])).toBe('zh-CN')
    expect(detectBrowserLocale(['zh-TW', 'en-US'])).toBe('zh-CN')
    expect(detectBrowserLocale(['ja-JP'])).toBe('ja')
    expect(detectBrowserLocale(['fil-PH'])).toBe('tl')
    expect(detectBrowserLocale(['pt-BR'])).toBe('pt')
    expect(detectBrowserLocale(['ko-KR'])).toBe('ko')
    expect(detectBrowserLocale(['es-ES'])).toBe('en')
    expect(detectBrowserLocale([])).toBe('en')
  })
})
