import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createTranslator,
  normalizeSourceLang,
  normalizeTargetLang,
  translateBatch,
  translateDetect,
  translateLanguages,
  translateProviders,
  translateText,
  translateToolMap,
  translateToolsSchema,
  type TranslateFetchLike
} from '../src/index.js'

const tempDirs: string[] = []

async function makeTempCacheFile(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mcp-translate-test-'))
  tempDirs.push(dir)
  return path.join(dir, 'translations.json')
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('mcps/translate 工具集', () => {
  it('导出的 schema 与 toolMap 一一对应（5 个工具）', () => {
    expect(translateToolsSchema.length).toBe(5)
    expect(Object.keys(translateToolMap).length).toBe(5)
  })

  it('语言归一化与 translate_languages 查询筛选正常', async () => {
    expect(normalizeTargetLang('zh-CN')).toBe('zh-CN')
    expect(normalizeTargetLang('zh_Hans')).toBe('zh-CN')
    expect(normalizeTargetLang('en-US')).toBe('en')
    expect(normalizeTargetLang('fil')).toBe('tl')
    expect(normalizeSourceLang(undefined)).toBe('auto')
    expect(normalizeSourceLang('ja_JP')).toBe('ja')

    const all = await translateLanguages({})
    expect(all.count).toBeGreaterThanOrEqual(25)

    const zh = await translateLanguages({ query: '中文' })
    expect(zh.count).toBe(2)
    expect(zh.languages.map((l) => l.code)).toEqual(['zh-CN', 'zh-TW'])

    const ja = await translateLanguages({ query: 'ja' })
    expect(ja.languages.some((l) => l.code === 'ja')).toBe(true)
  })

  it('translate_text 与 translate_batch 支持 Google 主引擎、缓存复用及 detectedLang', async () => {
    const cacheFile = await makeTempCacheFile()
    let calls = 0

    const fetchImpl: TranslateFetchLike = async (url, init) => {
      calls += 1
      expect(url).toContain('translate.googleapis.com')
      const params = new URLSearchParams(init?.body ?? '')
      const q = params.get('q') ?? ''
      const translated = q.replace('Hello world', '你好世界').replace('Open settings', '打开设置')
      return {
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify([[[translated, q, null, null, 1]], null, 'en'])
      }
    }

    const translator = createTranslator({ cacheFile, fetchImpl })

    const single = await translateText({ text: 'Hello world', targetLang: 'zh-CN' }, { translator })
    expect(single.ok).toBe(true)
    expect(single.translation).toBe('你好世界')
    expect(single.detectedLang).toBe('en')
    expect(single.provider).toBe('google')
    expect(single.cached).toBe(false)

    const cachedSingle = await translateText({ text: 'Hello world', targetLang: 'zh-CN' }, { translator })
    expect(cachedSingle.cached).toBe(true)
    expect(cachedSingle.provider).toBe('cache')
    expect(cachedSingle.translation).toBe('你好世界')
    expect(calls).toBe(1)

    const batch = await translateBatch({ texts: ['Hello world', 'Open settings'], targetLang: 'zh-CN' }, { translator })
    expect(batch.ok).toBe(true)
    expect(batch.cached).toBe(1)
    expect(batch.translated).toBe(1)
    expect(batch.translations).toEqual(['你好世界', '打开设置'])
    expect(calls).toBe(2)
  })

  it('Google 失败时自动降级 Edge，并支持 translate_detect 与 translate_providers', async () => {
    const cacheFile = await makeTempCacheFile()
    const fetchImpl: TranslateFetchLike = async (url) => {
      if (url.includes('translate.googleapis.com')) {
        throw new Error('ECONNRESET')
      }
      if (url.includes('edge.microsoft.com/translate/auth')) {
        return {
          status: 200,
          headers: { get: () => 'text/plain' },
          text: async () => 'fake-edge-token'
        }
      }
      if (url.includes('api-edge.cognitive.microsofttranslator.com')) {
        return {
          status: 200,
          headers: { get: () => 'application/json' },
          text: async () =>
            JSON.stringify([
              {
                detectedLanguage: { language: 'ja', score: 0.98 },
                translations: [{ text: 'Hello' }]
              }
            ])
        }
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const translator = createTranslator({ cacheFile, fetchImpl })
    const det = await translateDetect({ text: 'こんにちは世界' }, { translator })
    expect(det.ok).toBe(true)
    expect(det.language).toBe('ja')
    expect(det.languageName).toBe('Japanese')
    expect(det.confidence).toBe(0.98)
    expect(det.provider).toBe('edge')

    const status = await translateProviders({}, { translator })
    expect(status.providers.length).toBe(2)
    expect(status.providers.find((p) => p.id === 'google')?.cooldownRemainingMs).toBeGreaterThan(0)
    expect(status.cache.enabled).toBe(true)
  })
})
