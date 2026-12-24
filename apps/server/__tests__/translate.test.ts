import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createTranslator, normalizeTargetLang, type FetchLike } from '../src/translate.js'

const tempDirs: string[] = []

async function makeTempCacheFile(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'mcp-center-translate-'))
  tempDirs.push(dir)
  return path.join(dir, 'translations.json')
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('translate', () => {
  it('normalizes UI locales consistently', () => {
    expect(normalizeTargetLang('zh-CN')).toBe('zh-CN')
    expect(normalizeTargetLang('zh_Hans')).toBe('zh-CN')
    expect(normalizeTargetLang('en-US')).toBe('en')
    expect(normalizeTargetLang('fil')).toBe('tl')
  })

  it('uses Google Translate as primary provider and caches subsequent calls', async () => {
    const cacheFile = await makeTempCacheFile()
    let calls = 0

    const fetchImpl: FetchLike = async (url, init) => {
      calls += 1
      expect(url).toContain('translate.googleapis.com')
      const params = new URLSearchParams(init?.body ?? '')
      const q = params.get('q') ?? ''
      const translated = q
        .replace('Closes the page by its index.', '按索引关闭页面。')
        .replace('The ID of the page to close.', '要关闭的页面 ID。')
      return {
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify([[[translated, q, null, null, 1]]])
      }
    }

    const translator = createTranslator({ cacheFile, fetchImpl })
    const first = await translator.translate('zh-CN', ['Closes the page by its index.', 'The ID of the page to close.'])
    expect(first.ok).toBe(true)
    expect(first.provider).toBe('google')
    expect(first.translated).toBe(2)
    expect(first.cached).toBe(0)
    expect(first.translations).toEqual(['按索引关闭页面。', '要关闭的页面 ID。'])
    expect(calls).toBe(1)

    const second = await translator.translate('zh-CN', [
      'Closes the page by its index.',
      'The ID of the page to close.'
    ])
    expect(second.ok).toBe(true)
    expect(second.provider).toBe('cache')
    expect(second.cached).toBe(2)
    expect(second.translated).toBe(0)
    expect(second.translations).toEqual(['按索引关闭页面。', '要关闭的页面 ID。'])
    expect(calls).toBe(1)
  })

  it('falls back to Microsoft Edge Translate when Google fails', async () => {
    const cacheFile = await makeTempCacheFile()
    const visited: string[] = []

    const fetchImpl: FetchLike = async (url, init) => {
      visited.push(url)
      if (url.includes('translate.googleapis.com')) {
        throw new Error('ECONNRESET')
      }
      if (url.includes('edge.microsoft.com/translate/auth')) {
        return {
          status: 200,
          headers: { get: () => 'text/plain' },
          text: async () => 'fake-edge-jwt-token'
        }
      }
      if (url.includes('api-edge.cognitive.microsofttranslator.com')) {
        expect(url).toContain('to=zh-Hans')
        expect(init?.headers?.authorization).toBe('Bearer fake-edge-jwt-token')
        return {
          status: 200,
          headers: { get: () => 'application/json' },
          text: async () =>
            JSON.stringify([{ translations: [{ text: '列出所有页面' }] }, { translations: [{ text: '创建新页面' }] }])
        }
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const translator = createTranslator({ cacheFile, fetchImpl })
    const res = await translator.translate('zh-CN', ['List all pages', 'Create a new page'])
    expect(res.ok).toBe(true)
    expect(res.provider).toBe('edge')
    expect(res.translations).toEqual(['列出所有页面', '创建新页面'])
    expect(visited.some((u) => u.includes('translate.googleapis.com'))).toBe(true)
    expect(visited.some((u) => u.includes('api-edge.cognitive.microsofttranslator.com'))).toBe(true)
  })

  it('returns original text gracefully when all providers fail', async () => {
    const cacheFile = await makeTempCacheFile()
    const fetchImpl: FetchLike = async () => {
      throw new Error('Network unreachable')
    }

    const translator = createTranslator({ cacheFile, fetchImpl })
    const res = await translator.translate('zh-CN', ['Open URL'])
    expect(res.ok).toBe(false)
    expect(res.provider).toBe('none')
    expect(res.translations).toEqual(['Open URL'])
    expect(res.error).toContain('Google:')
    expect(res.error).toContain('Edge:')
  })
})
