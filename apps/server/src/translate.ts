import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ToolTranslateResponse, TranslateProvider } from '@iss-ai/mcp-center-shared'
import { centerHome } from '@iss-ai/mcp-center-shared/node'
import { proxyFetch, type ProxyFetchInit, type SimpleResponse } from './proxied-fetch.js'

const GOOGLE_ENDPOINT = 'https://translate.googleapis.com/translate_a/single'
const EDGE_AUTH_ENDPOINT = 'https://edge.microsoft.com/translate/auth'
const EDGE_TRANSLATE_ENDPOINT = 'https://api-edge.cognitive.microsofttranslator.com/translate'

const DEFAULT_TIMEOUT_MS = 6_000
const GOOGLE_COOLDOWN_MS = 120_000
const EDGE_TOKEN_TTL_MS = 8 * 60_000
const MAX_CACHE_ENTRIES = 5_000
const MAX_GOOGLE_BATCH_CHARS = 2_400
const MAX_EDGE_BATCH_ITEMS = 50
const MAX_EDGE_BATCH_CHARS = 4_000

const GOOGLE_LANG_MAP: Record<string, string> = {
  'zh-cn': 'zh-CN',
  'zh-hans': 'zh-CN',
  zh: 'zh-CN',
  'zh-tw': 'zh-TW',
  'zh-hant': 'zh-TW',
  en: 'en',
  ko: 'ko',
  ja: 'ja',
  fr: 'fr',
  ru: 'ru',
  de: 'de',
  id: 'id',
  tl: 'tl',
  fil: 'tl',
  sq: 'sq',
  tr: 'tr',
  my: 'my',
  th: 'th',
  vi: 'vi',
  pl: 'pl',
  pt: 'pt'
}

const EDGE_LANG_MAP: Record<string, string> = {
  'zh-cn': 'zh-Hans',
  'zh-hans': 'zh-Hans',
  zh: 'zh-Hans',
  'zh-tw': 'zh-Hant',
  'zh-hant': 'zh-Hant',
  en: 'en',
  ko: 'ko',
  ja: 'ja',
  fr: 'fr',
  ru: 'ru',
  de: 'de',
  id: 'id',
  tl: 'fil',
  fil: 'fil',
  sq: 'sq',
  tr: 'tr',
  my: 'my',
  th: 'th',
  vi: 'vi',
  pl: 'pl',
  pt: 'pt'
}

export type FetchLike = (url: string, init?: ProxyFetchInit) => Promise<SimpleResponse>

export interface TranslatorOptions {
  cacheFile?: string
  fetchImpl?: FetchLike
  timeoutMs?: number
  now?: () => number
}

export interface Translator {
  translate(targetLang: string, texts: readonly string[]): Promise<ToolTranslateResponse>
}

interface CachePayload {
  version: 1
  entries: Record<string, string>
}

export function normalizeTargetLang(raw: string): string {
  const cleaned = raw.trim().replace(/_/g, '-')
  if (!cleaned) return 'en'
  const lower = cleaned.toLowerCase()
  if (GOOGLE_LANG_MAP[lower]) return GOOGLE_LANG_MAP[lower]
  const base = lower.split('-')[0] ?? ''
  return GOOGLE_LANG_MAP[base] ?? cleaned
}

function toGoogleLang(normalized: string): string {
  return GOOGLE_LANG_MAP[normalized.toLowerCase()] ?? normalized
}

function toEdgeLang(normalized: string): string {
  return EDGE_LANG_MAP[normalized.toLowerCase()] ?? normalized
}

function cacheKey(targetLang: string, text: string): string {
  const digest = createHash('sha1').update(text).digest('hex').slice(0, 16)
  return `${targetLang}:${digest}`
}

function withTimeout(ms: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  timer.unref?.()
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer)
  }
}

function chunkTexts(texts: readonly string[], maxChars: number, maxItems: number): string[][] {
  const chunks: string[][] = []
  let current: string[] = []
  let chars = 0

  for (const text of texts) {
    const len = text.length + 16
    if (current.length > 0 && (current.length >= maxItems || chars + len > maxChars)) {
      chunks.push(current)
      current = []
      chars = 0
    }
    current.push(text)
    chars += len
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

function parseGooglePayload(raw: string): string {
  const parsed = JSON.parse(raw) as unknown
  if (!Array.isArray(parsed) || !Array.isArray(parsed[0])) {
    throw new Error('Unexpected Google Translate response shape')
  }
  const segments = parsed[0] as unknown[]
  let out = ''
  for (const segment of segments) {
    if (Array.isArray(segment) && typeof segment[0] === 'string') {
      out += segment[0]
    }
  }
  return out
}

async function translateGoogleSingle(
  text: string,
  lang: string,
  fetchImpl: FetchLike,
  timeoutMs: number
): Promise<string> {
  const url = `${GOOGLE_ENDPOINT}?client=gtx&sl=auto&tl=${encodeURIComponent(lang)}&dt=t`
  const body = new URLSearchParams({ q: text }).toString()
  const { signal, clear } = withTimeout(timeoutMs)
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded;charset=utf-8',
        'user-agent': 'Mozilla/5.0'
      },
      body,
      signal
    })
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Google Translate HTTP ${res.status}`)
    }
    const raw = await res.text()
    return parseGooglePayload(raw).trim() || text
  } finally {
    clear()
  }
}

async function translateGoogleBatch(
  texts: readonly string[],
  lang: string,
  fetchImpl: FetchLike,
  timeoutMs: number
): Promise<string[]> {
  if (texts.length === 0) return []
  if (texts.length === 1) {
    return [await translateGoogleSingle(texts[0]!, lang, fetchImpl, timeoutMs)]
  }

  const results: string[] = []
  const chunks = chunkTexts(texts, MAX_GOOGLE_BATCH_CHARS, 25)
  for (const chunk of chunks) {
    if (chunk.length === 1) {
      results.push(await translateGoogleSingle(chunk[0]!, lang, fetchImpl, timeoutMs))
      continue
    }

    const joined = chunk.map((item, idx) => `[[[${idx}]]]\n${item}`).join('\n')
    const translated = await translateGoogleSingle(joined, lang, fetchImpl, timeoutMs)
    const parts = splitMarkedBatch(translated, chunk.length)
    if (parts) {
      for (let i = 0; i < chunk.length; i += 1) {
        results.push(parts[i]!.trim() || chunk[i]!)
      }
      continue
    }

    // 极少数情况下分隔符被改写，退回逐条翻译该批次以保证严格 1-to-1 对齐
    for (const item of chunk) {
      results.push(await translateGoogleSingle(item, lang, fetchImpl, timeoutMs))
    }
  }
  return results
}

function splitMarkedBatch(text: string, expected: number): string[] | null {
  const regex = /\[\s*\[\s*\[\s*(\d+)\s*\]\s*\]\s*\]/g
  const matches: Array<{ index: number; start: number; end: number }> = []
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    matches.push({
      index: Number(match[1]),
      start: match.index,
      end: match.index + match[0].length
    })
  }
  if (matches.length !== expected) return null

  const out: string[] = new Array(expected).fill('')
  for (let i = 0; i < matches.length; i += 1) {
    const current = matches[i]!
    if (current.index !== i) return null
    const nextStart = i + 1 < matches.length ? matches[i + 1]!.start : text.length
    out[i] = text.slice(current.end, nextStart).trim()
  }
  return out
}

export function createTranslator(options: TranslatorOptions = {}): Translator {
  const cacheFile = options.cacheFile ?? path.join(centerHome(), 'cache', 'translations.json')
  const fetchImpl = options.fetchImpl ?? proxyFetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = options.now ?? (() => Date.now())

  const cache = new Map<string, string>()
  let cacheLoaded = false
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let googleBlockedUntil = 0
  let edgeToken = ''
  let edgeTokenExpiresAt = 0

  async function ensureCacheLoaded(): Promise<void> {
    if (cacheLoaded) return
    cacheLoaded = true
    try {
      const raw = await readFile(cacheFile, 'utf8')
      const parsed = JSON.parse(raw) as Partial<CachePayload>
      if (parsed && parsed.entries && typeof parsed.entries === 'object') {
        for (const [key, value] of Object.entries(parsed.entries)) {
          if (typeof value === 'string') cache.set(key, value)
        }
      }
    } catch {
      // 首次运行或缓存损坏时静默忽略
    }
  }

  function schedulePersist(): void {
    if (saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      void persistCache()
    }, 500)
    saveTimer.unref?.()
  }

  async function persistCache(): Promise<void> {
    try {
      while (cache.size > MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value
        if (oldest === undefined) break
        cache.delete(oldest)
      }
      const dir = path.dirname(cacheFile)
      await mkdir(dir, { recursive: true })
      const payload: CachePayload = {
        version: 1,
        entries: Object.fromEntries(cache.entries())
      }
      const tmp = `${cacheFile}.${process.pid}.${now()}.tmp`
      await writeFile(tmp, JSON.stringify(payload), 'utf8')
      await rename(tmp, cacheFile)
    } catch {
      // 磁盘缓存写入失败不影响主流程
    }
  }

  async function getEdgeToken(): Promise<string> {
    if (edgeToken && now() < edgeTokenExpiresAt) return edgeToken
    const { signal, clear } = withTimeout(timeoutMs)
    try {
      const res = await fetchImpl(EDGE_AUTH_ENDPOINT, {
        method: 'GET',
        headers: { 'user-agent': 'Mozilla/5.0' },
        signal
      })
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Edge Translate auth HTTP ${res.status}`)
      }
      const token = (await res.text()).trim()
      if (!token) throw new Error('Empty Edge Translate token')
      edgeToken = token
      edgeTokenExpiresAt = now() + EDGE_TOKEN_TTL_MS
      return token
    } finally {
      clear()
    }
  }

  async function translateEdgeBatch(texts: readonly string[], lang: string): Promise<string[]> {
    if (texts.length === 0) return []
    const token = await getEdgeToken()
    const chunks = chunkTexts(texts, MAX_EDGE_BATCH_CHARS, MAX_EDGE_BATCH_ITEMS)
    const results: string[] = []

    for (const chunk of chunks) {
      const url = `${EDGE_TRANSLATE_ENDPOINT}?from=&to=${encodeURIComponent(lang)}&api-version=3.0&includeSentenceLength=false`
      const { signal, clear } = withTimeout(timeoutMs)
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json;charset=utf-8',
            'user-agent': 'Mozilla/5.0'
          },
          body: JSON.stringify(chunk.map((Text) => ({ Text }))),
          signal
        })
        if (res.status === 401) {
          edgeToken = ''
          edgeTokenExpiresAt = 0
        }
        if (res.status < 200 || res.status >= 300) {
          throw new Error(`Edge Translate HTTP ${res.status}`)
        }
        const parsed = JSON.parse(await res.text()) as Array<{ translations?: Array<{ text?: string }> }>
        if (!Array.isArray(parsed) || parsed.length !== chunk.length) {
          throw new Error('Unexpected Edge Translate response shape')
        }
        for (let i = 0; i < chunk.length; i += 1) {
          const text = parsed[i]?.translations?.[0]?.text
          results.push(typeof text === 'string' && text.trim() ? text.trim() : chunk[i]!)
        }
      } finally {
        clear()
      }
    }
    return results
  }

  async function translate(rawTargetLang: string, rawTexts: readonly string[]): Promise<ToolTranslateResponse> {
    await ensureCacheLoaded()
    const targetLang = normalizeTargetLang(rawTargetLang)
    const output = rawTexts.map((text) => text)

    const missingUnique: string[] = []
    const missingMap = new Map<string, number[]>()
    let cachedCount = 0

    for (let i = 0; i < rawTexts.length; i += 1) {
      const text = rawTexts[i] ?? ''
      if (!text.trim()) continue
      const key = cacheKey(targetLang, text)
      const hit = cache.get(key)
      if (hit !== undefined) {
        output[i] = hit
        cachedCount += 1
        continue
      }
      const indices = missingMap.get(text)
      if (indices) {
        indices.push(i)
      } else {
        missingMap.set(text, [i])
        missingUnique.push(text)
      }
    }

    if (missingUnique.length === 0) {
      return {
        ok: true,
        targetLang,
        translations: output,
        provider: cachedCount > 0 ? 'cache' : 'none',
        cached: cachedCount,
        translated: 0
      }
    }

    const errors: string[] = []
    let provider: TranslateProvider = 'none'
    let translatedUnique: string[] | null = null

    const tryGoogle = now() >= googleBlockedUntil
    if (tryGoogle) {
      try {
        translatedUnique = await translateGoogleBatch(missingUnique, toGoogleLang(targetLang), fetchImpl, timeoutMs)
        provider = 'google'
      } catch (cause) {
        googleBlockedUntil = now() + GOOGLE_COOLDOWN_MS
        errors.push(`Google: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
    }

    if (!translatedUnique) {
      try {
        translatedUnique = await translateEdgeBatch(missingUnique, toEdgeLang(targetLang))
        provider = 'edge'
      } catch (cause) {
        errors.push(`Edge: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
    }

    // 若之前因冷却跳过了 Google 且 Edge 失败，再补试一次 Google
    if (!translatedUnique && !tryGoogle) {
      try {
        translatedUnique = await translateGoogleBatch(missingUnique, toGoogleLang(targetLang), fetchImpl, timeoutMs)
        googleBlockedUntil = 0
        provider = 'google'
      } catch (cause) {
        errors.push(`Google: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
    }

    if (!translatedUnique) {
      return {
        ok: cachedCount > 0,
        targetLang,
        translations: output,
        provider: cachedCount > 0 ? 'cache' : 'none',
        cached: cachedCount,
        translated: 0,
        error: errors.join('; ') || 'All translation providers failed'
      }
    }

    let translatedCount = 0
    for (let i = 0; i < missingUnique.length; i += 1) {
      const source = missingUnique[i]!
      const translated = translatedUnique[i] ?? source
      cache.set(cacheKey(targetLang, source), translated)
      const indices = missingMap.get(source) ?? []
      for (const idx of indices) {
        output[idx] = translated
        translatedCount += 1
      }
    }
    schedulePersist()

    return {
      ok: true,
      targetLang,
      translations: output,
      provider,
      cached: cachedCount,
      translated: translatedCount
    }
  }

  return { translate }
}

let sharedTranslator: Translator | null = null

export function getSharedTranslator(): Translator {
  if (!sharedTranslator) {
    sharedTranslator = createTranslator()
  }
  return sharedTranslator
}
