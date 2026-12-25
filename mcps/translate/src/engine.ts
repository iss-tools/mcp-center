import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { findLanguageInfo, normalizeSourceLang, normalizeTargetLang, toEdgeLang, toGoogleLang } from './languages.js'
import type {
  TranslateBatchResult,
  TranslateCallOptions,
  TranslateDetectResult,
  TranslateEngineChoice,
  TranslateFetchInit,
  TranslateFetchLike,
  TranslateFetchResponse,
  TranslateProvider,
  TranslateProvidersResult,
  TranslateTextResult,
  Translator,
  TranslatorOptions
} from './types.js'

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

interface CachePayload {
  version: 1
  entries: Record<string, string>
}

interface GoogleSingleResult {
  translation: string
  detectedLang?: string
}

interface EdgeBatchItemResult {
  translation: string
  detectedLang?: string
  confidence?: number
}

const defaultFetch: TranslateFetchLike = async (
  url: string,
  init?: TranslateFetchInit
): Promise<TranslateFetchResponse> => {
  const res = await fetch(url, {
    method: init?.method,
    headers: init?.headers,
    body: init?.body,
    signal: init?.signal
  })
  return {
    status: res.status,
    headers: { get: (name: string) => res.headers.get(name) },
    text: () => res.text()
  }
}

function defaultCacheFile(): string {
  const home = process.env.MCP_CENTER_HOME?.trim() || path.join(os.homedir(), '.mcp-center')
  return path.join(home, 'cache', 'translations.json')
}

function cacheKey(sourceLang: string, targetLang: string, text: string): string {
  const digest = createHash('sha1').update(text).digest('hex').slice(0, 16)
  // 保持 sourceLang === 'auto' 时与历史缓存文件 key 格式完全一致
  return sourceLang === 'auto' ? `${targetLang}:${digest}` : `${sourceLang}->${targetLang}:${digest}`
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

function parseGooglePayload(raw: string): GoogleSingleResult {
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
  const detectedRaw = typeof parsed[2] === 'string' && parsed[2].trim() ? parsed[2].trim() : undefined
  const detectedLang = detectedRaw ? normalizeTargetLang(detectedRaw) : undefined
  return { translation: out, ...(detectedLang ? { detectedLang } : {}) }
}

async function translateGoogleSingle(
  text: string,
  sourceLang: string,
  targetLang: string,
  fetchImpl: TranslateFetchLike,
  timeoutMs: number
): Promise<GoogleSingleResult> {
  const url = `${GOOGLE_ENDPOINT}?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&dt=t`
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
    const parsed = parseGooglePayload(raw)
    return {
      translation: parsed.translation.trim() || text,
      ...(parsed.detectedLang ? { detectedLang: parsed.detectedLang } : {})
    }
  } finally {
    clear()
  }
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

async function translateGoogleBatch(
  texts: readonly string[],
  sourceLang: string,
  targetLang: string,
  fetchImpl: TranslateFetchLike,
  timeoutMs: number
): Promise<GoogleSingleResult[]> {
  if (texts.length === 0) return []
  if (texts.length === 1) {
    return [await translateGoogleSingle(texts[0]!, sourceLang, targetLang, fetchImpl, timeoutMs)]
  }

  const results: GoogleSingleResult[] = []
  const chunks = chunkTexts(texts, MAX_GOOGLE_BATCH_CHARS, 25)
  for (const chunk of chunks) {
    if (chunk.length === 1) {
      results.push(await translateGoogleSingle(chunk[0]!, sourceLang, targetLang, fetchImpl, timeoutMs))
      continue
    }

    const joined = chunk.map((item, idx) => `[[[${idx}]]]\n${item}`).join('\n')
    const translated = await translateGoogleSingle(joined, sourceLang, targetLang, fetchImpl, timeoutMs)
    const parts = splitMarkedBatch(translated.translation, chunk.length)
    if (parts) {
      for (let i = 0; i < chunk.length; i += 1) {
        results.push({
          translation: parts[i]!.trim() || chunk[i]!,
          ...(translated.detectedLang ? { detectedLang: translated.detectedLang } : {})
        })
      }
      continue
    }

    for (const item of chunk) {
      results.push(await translateGoogleSingle(item, sourceLang, targetLang, fetchImpl, timeoutMs))
    }
  }
  return results
}

export function createTranslator(options: TranslatorOptions = {}): Translator {
  const cacheFile = options.cacheFile === null ? null : (options.cacheFile ?? defaultCacheFile())
  const fetchImpl = options.fetchImpl ?? defaultFetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const now = options.now ?? (() => Date.now())

  const cache = new Map<string, string>()
  let cacheLoaded = false
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let googleBlockedUntil = 0
  let edgeToken = ''
  let edgeTokenExpiresAt = 0

  async function ensureCacheLoaded(): Promise<void> {
    if (cacheLoaded || !cacheFile) return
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
    if (!cacheFile || saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      void persistCache()
    }, 500)
    saveTimer.unref?.()
  }

  async function persistCache(): Promise<void> {
    if (!cacheFile) return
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

  async function translateEdgeBatch(
    texts: readonly string[],
    sourceLang: string,
    targetLang: string
  ): Promise<EdgeBatchItemResult[]> {
    if (texts.length === 0) return []
    const token = await getEdgeToken()
    const chunks = chunkTexts(texts, MAX_EDGE_BATCH_CHARS, MAX_EDGE_BATCH_ITEMS)
    const results: EdgeBatchItemResult[] = []

    for (const chunk of chunks) {
      const fromParam = encodeURIComponent(sourceLang)
      const url = `${EDGE_TRANSLATE_ENDPOINT}?from=${fromParam}&to=${encodeURIComponent(targetLang)}&api-version=3.0&includeSentenceLength=false`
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
        const parsed = JSON.parse(await res.text()) as Array<{
          detectedLanguage?: { language?: string; score?: number }
          translations?: Array<{ text?: string }>
        }>
        if (!Array.isArray(parsed) || parsed.length !== chunk.length) {
          throw new Error('Unexpected Edge Translate response shape')
        }
        for (let i = 0; i < chunk.length; i += 1) {
          const item = parsed[i]
          const text = item?.translations?.[0]?.text
          const detRaw = item?.detectedLanguage?.language?.trim()
          const detectedLang = detRaw ? normalizeTargetLang(detRaw) : undefined
          const confidence =
            typeof item?.detectedLanguage?.score === 'number'
              ? Math.round(item.detectedLanguage.score * 1000) / 1000
              : undefined
          results.push({
            translation: typeof text === 'string' && text.trim() ? text.trim() : chunk[i]!,
            ...(detectedLang ? { detectedLang } : {}),
            ...(confidence !== undefined ? { confidence } : {})
          })
        }
      } finally {
        clear()
      }
    }
    return results
  }

  async function runProviders(
    texts: readonly string[],
    sourceLang: string,
    targetLang: string,
    choice: TranslateEngineChoice
  ): Promise<{
    provider: 'google' | 'edge' | 'none'
    items: EdgeBatchItemResult[] | null
    errors: string[]
  }> {
    const errors: string[] = []
    const gSource = toGoogleLang(sourceLang)
    const gTarget = toGoogleLang(targetLang)
    const eSource = toEdgeLang(sourceLang)
    const eTarget = toEdgeLang(targetLang)

    if (choice === 'google') {
      try {
        const res = await translateGoogleBatch(texts, gSource, gTarget, fetchImpl, timeoutMs)
        googleBlockedUntil = 0
        return { provider: 'google', items: res, errors }
      } catch (cause) {
        googleBlockedUntil = now() + GOOGLE_COOLDOWN_MS
        errors.push(`Google: ${cause instanceof Error ? cause.message : String(cause)}`)
        return { provider: 'none', items: null, errors }
      }
    }

    if (choice === 'edge') {
      try {
        const res = await translateEdgeBatch(texts, eSource, eTarget)
        return { provider: 'edge', items: res, errors }
      } catch (cause) {
        errors.push(`Edge: ${cause instanceof Error ? cause.message : String(cause)}`)
        return { provider: 'none', items: null, errors }
      }
    }

    // auto 模式：优先 Google（未处于冷却期时）-> 降级 Edge -> 补试 Google
    const tryGoogle = now() >= googleBlockedUntil
    if (tryGoogle) {
      try {
        const res = await translateGoogleBatch(texts, gSource, gTarget, fetchImpl, timeoutMs)
        return { provider: 'google', items: res, errors }
      } catch (cause) {
        googleBlockedUntil = now() + GOOGLE_COOLDOWN_MS
        errors.push(`Google: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
    }

    try {
      const res = await translateEdgeBatch(texts, eSource, eTarget)
      return { provider: 'edge', items: res, errors }
    } catch (cause) {
      errors.push(`Edge: ${cause instanceof Error ? cause.message : String(cause)}`)
    }

    if (!tryGoogle) {
      try {
        const res = await translateGoogleBatch(texts, gSource, gTarget, fetchImpl, timeoutMs)
        googleBlockedUntil = 0
        return { provider: 'google', items: res, errors }
      } catch (cause) {
        errors.push(`Google: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
    }

    return { provider: 'none', items: null, errors }
  }

  async function translate(
    rawTargetLang: string,
    rawTexts: readonly string[],
    options: TranslateCallOptions = {}
  ): Promise<TranslateBatchResult> {
    await ensureCacheLoaded()
    const targetLang = normalizeTargetLang(rawTargetLang)
    const sourceLang = normalizeSourceLang(options.sourceLang)
    const choice: TranslateEngineChoice = options.provider ?? 'auto'
    const bypassCache = Boolean(options.bypassCache)
    const output = rawTexts.map((text) => text)

    const missingUnique: string[] = []
    const missingMap = new Map<string, number[]>()
    let cachedCount = 0

    for (let i = 0; i < rawTexts.length; i += 1) {
      const text = rawTexts[i] ?? ''
      if (!text.trim()) continue
      if (!bypassCache) {
        const hit = cache.get(cacheKey(sourceLang, targetLang, text))
        if (hit !== undefined) {
          output[i] = hit
          cachedCount += 1
          continue
        }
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
        sourceLang,
        targetLang,
        translations: output,
        provider: cachedCount > 0 ? 'cache' : 'none',
        cached: cachedCount,
        translated: 0
      }
    }

    const { provider, items, errors } = await runProviders(missingUnique, sourceLang, targetLang, choice)
    if (!items) {
      return {
        ok: cachedCount > 0,
        sourceLang,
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
      const translated = items[i]?.translation ?? source
      cache.set(cacheKey(sourceLang, targetLang, source), translated)
      const indices = missingMap.get(source) ?? []
      for (const idx of indices) {
        output[idx] = translated
        translatedCount += 1
      }
    }
    schedulePersist()

    return {
      ok: true,
      sourceLang,
      targetLang,
      translations: output,
      provider: provider as TranslateProvider,
      cached: cachedCount,
      translated: translatedCount
    }
  }

  async function translateText(
    text: string,
    rawTargetLang: string,
    options: TranslateCallOptions = {}
  ): Promise<TranslateTextResult> {
    await ensureCacheLoaded()
    const targetLang = normalizeTargetLang(rawTargetLang)
    const sourceLang = normalizeSourceLang(options.sourceLang)
    const choice: TranslateEngineChoice = options.provider ?? 'auto'
    const bypassCache = Boolean(options.bypassCache)

    if (!text.trim()) {
      return {
        ok: true,
        text,
        translation: text,
        sourceLang,
        targetLang,
        provider: 'none',
        cached: false
      }
    }

    if (!bypassCache) {
      const hit = cache.get(cacheKey(sourceLang, targetLang, text))
      if (hit !== undefined) {
        return {
          ok: true,
          text,
          translation: hit,
          sourceLang,
          targetLang,
          provider: 'cache',
          cached: true
        }
      }
    }

    const { provider, items, errors } = await runProviders([text], sourceLang, targetLang, choice)
    if (!items || !items[0]) {
      return {
        ok: false,
        text,
        translation: text,
        sourceLang,
        targetLang,
        provider: 'none',
        cached: false,
        error: errors.join('; ') || 'All translation providers failed'
      }
    }

    const first = items[0]
    cache.set(cacheKey(sourceLang, targetLang, text), first.translation)
    schedulePersist()

    return {
      ok: true,
      text,
      translation: first.translation,
      sourceLang,
      ...(first.detectedLang ? { detectedLang: first.detectedLang } : {}),
      targetLang,
      provider,
      cached: false
    }
  }

  async function detectLanguage(
    text: string,
    options: { provider?: TranslateEngineChoice } = {}
  ): Promise<TranslateDetectResult> {
    const sample = text.trim().slice(0, 1_000)
    if (!sample) {
      return { ok: false, language: '', provider: 'none', error: '待检测文本不能为空' }
    }
    const choice: TranslateEngineChoice = options.provider ?? 'auto'
    const { provider, items, errors } = await runProviders([sample], 'auto', 'en', choice)
    const first = items?.[0]
    if (!first || !first.detectedLang) {
      return {
        ok: false,
        language: '',
        provider: 'none',
        error: errors.join('; ') || '未能识别文本语种'
      }
    }
    const info = findLanguageInfo(first.detectedLang)
    return {
      ok: true,
      language: first.detectedLang,
      ...(info ? { languageName: info.name } : {}),
      ...(first.confidence !== undefined ? { confidence: first.confidence } : {}),
      provider: provider === 'none' ? 'none' : provider
    }
  }

  async function status(): Promise<TranslateProvidersResult> {
    await ensureCacheLoaded()
    const cooldown = Math.max(0, googleBlockedUntil - now())
    return {
      providers: [
        {
          id: 'google',
          name: 'Google Translate (GTX)',
          requiresApiKey: false,
          supportsSourceLang: true,
          supportsDetect: true,
          supportsBatch: true,
          cooldownRemainingMs: cooldown
        },
        {
          id: 'edge',
          name: 'Microsoft Edge Translator',
          requiresApiKey: false,
          supportsSourceLang: true,
          supportsDetect: true,
          supportsBatch: true,
          cooldownRemainingMs: 0
        }
      ],
      cache: {
        enabled: cacheFile !== null,
        file: cacheFile,
        entries: cache.size
      }
    }
  }

  return { translate, translateText, detectLanguage, status }
}

let defaultSharedTranslator: Translator | null = null

export function getSharedTranslator(): Translator {
  if (!defaultSharedTranslator) {
    defaultSharedTranslator = createTranslator()
  }
  return defaultSharedTranslator
}
