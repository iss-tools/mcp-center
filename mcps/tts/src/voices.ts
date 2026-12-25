import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildVoiceHeaders, EDGE_VOICE_LIST_URL, EdgeDrm, SEC_MS_GEC_VERSION } from './drm.js'
import type {
  EdgeVoiceInfo,
  RawEdgeVoice,
  TtsFetchInit,
  TtsFetchLike,
  TtsFetchResponse,
  TtsVoicesFilter,
  TtsVoicesResult
} from './types.js'

const VOICE_CACHE_TTL_MS = 24 * 60 * 60_000
const DEFAULT_VOICE_TIMEOUT_MS = 10_000

interface VoiceCachePayload {
  version: 1
  updatedAt: number
  voices: EdgeVoiceInfo[]
}

const defaultFetch: TtsFetchLike = async (url: string, init?: TtsFetchInit): Promise<TtsFetchResponse> => {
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

export function defaultVoiceCacheFile(): string {
  const home = process.env.MCP_CENTER_HOME?.trim() || path.join(os.homedir(), '.mcp-center')
  return path.join(home, 'cache', 'edge-tts-voices.json')
}

export function normalizeRawVoice(raw: RawEdgeVoice): EdgeVoiceInfo {
  const locale = (raw.Locale ?? '').trim()
  const language = locale.split('-')[0]?.toLowerCase() ?? ''
  const shortName = (raw.ShortName ?? raw.Name ?? '').trim()
  const friendlyName = (raw.FriendlyName ?? shortName).trim()
  const categories = Array.isArray(raw.VoiceTag?.ContentCategories)
    ? raw.VoiceTag!.ContentCategories!.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0
      )
    : []
  const personalities = Array.isArray(raw.VoiceTag?.VoicePersonalities)
    ? raw.VoiceTag!.VoicePersonalities!.filter(
        (item): item is string => typeof item === 'string' && item.trim().length > 0
      )
    : []
  const multilingual = /multilingual/i.test(shortName) || /multilingual/i.test(friendlyName)

  return {
    shortName,
    name: (raw.Name ?? shortName).trim(),
    friendlyName,
    locale,
    language,
    gender: (raw.Gender ?? '').trim(),
    contentCategories: categories,
    voicePersonalities: personalities,
    status: (raw.Status ?? 'GA').trim(),
    suggestedCodec: (raw.SuggestedCodec ?? 'audio-24khz-48kbitrate-mono-mp3').trim(),
    multilingual
  }
}

export function filterVoices(
  allVoices: readonly EdgeVoiceInfo[],
  filter: TtsVoicesFilter = {}
): {
  matched: EdgeVoiceInfo[]
  page: EdgeVoiceInfo[]
  offset: number
  locales: Record<string, number>
} {
  const localeNeedle = filter.locale?.trim().toLowerCase().replace(/_/g, '-')
  const genderNeedle = filter.gender?.trim().toLowerCase()
  const categoryNeedle = filter.category?.trim().toLowerCase()
  const personalityNeedle = filter.personality?.trim().toLowerCase()
  const queryNeedle = filter.query?.trim().toLowerCase()

  const matched = allVoices.filter((voice) => {
    if (localeNeedle) {
      const vLocale = voice.locale.toLowerCase()
      const vLang = voice.language.toLowerCase()
      if (vLocale !== localeNeedle && !vLocale.startsWith(`${localeNeedle}-`) && vLang !== localeNeedle) {
        return false
      }
    }
    if (genderNeedle && voice.gender.toLowerCase() !== genderNeedle) return false
    if (typeof filter.multilingual === 'boolean' && voice.multilingual !== filter.multilingual) return false
    if (categoryNeedle && !voice.contentCategories.some((cat) => cat.toLowerCase().includes(categoryNeedle))) {
      return false
    }
    if (personalityNeedle && !voice.voicePersonalities.some((p) => p.toLowerCase().includes(personalityNeedle))) {
      return false
    }
    if (queryNeedle) {
      const hay = [
        voice.shortName,
        voice.friendlyName,
        voice.locale,
        voice.gender,
        ...voice.contentCategories,
        ...voice.voicePersonalities
      ]
        .join(' ')
        .toLowerCase()
      if (!hay.includes(queryNeedle)) return false
    }
    return true
  })

  const locales: Record<string, number> = {}
  for (const voice of matched) {
    locales[voice.locale] = (locales[voice.locale] ?? 0) + 1
  }

  const offset = Math.max(0, Math.floor(filter.offset ?? 0))
  const limit = Math.max(1, Math.min(500, Math.floor(filter.limit ?? 50)))
  const page = matched.slice(offset, offset + limit)

  return { matched, page, offset, locales }
}

export class EdgeVoiceCatalog {
  private memoryVoices: EdgeVoiceInfo[] | null = null
  private updatedAt: number | null = null
  private diskLoaded = false
  private readonly cacheFile: string | null
  private readonly fetchImpl: TtsFetchLike
  private readonly timeoutMs: number
  private readonly now: () => number

  constructor(
    private readonly drm: EdgeDrm,
    options: {
      cacheFile?: string | null
      fetchImpl?: TtsFetchLike
      timeoutMs?: number
      now?: () => number
    } = {}
  ) {
    this.cacheFile = options.cacheFile === null ? null : (options.cacheFile ?? defaultVoiceCacheFile())
    this.fetchImpl = options.fetchImpl ?? defaultFetch
    this.timeoutMs = options.timeoutMs ?? DEFAULT_VOICE_TIMEOUT_MS
    this.now = options.now ?? (() => Date.now())
  }

  async ensureDiskLoaded(): Promise<void> {
    if (this.diskLoaded || !this.cacheFile) return
    this.diskLoaded = true
    try {
      const raw = await readFile(this.cacheFile, 'utf8')
      const parsed = JSON.parse(raw) as Partial<VoiceCachePayload>
      if (parsed && Array.isArray(parsed.voices) && parsed.voices.length > 0) {
        this.memoryVoices = parsed.voices
        this.updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : null
      }
    } catch {
      // 首次运行或缓存损坏时静默忽略
    }
  }

  private async persistDisk(voices: EdgeVoiceInfo[], updatedAt: number): Promise<void> {
    if (!this.cacheFile) return
    try {
      await mkdir(path.dirname(this.cacheFile), { recursive: true })
      const payload: VoiceCachePayload = { version: 1, updatedAt, voices }
      const tmp = `${this.cacheFile}.${process.pid}.${this.now()}.tmp`
      await writeFile(tmp, JSON.stringify(payload), 'utf8')
      await rename(tmp, this.cacheFile)
    } catch {
      // 缓存写入失败不影响主流程
    }
  }

  private async fetchRemoteOnce(): Promise<{ status: number; dateHeader: string | null; voices?: EdgeVoiceInfo[] }> {
    const token = this.drm.generateToken()
    const url = `${EDGE_VOICE_LIST_URL}&Sec-MS-GEC=${encodeURIComponent(token)}&Sec-MS-GEC-Version=${encodeURIComponent(SEC_MS_GEC_VERSION)}`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    timer.unref?.()
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: buildVoiceHeaders(),
        signal: controller.signal
      })
      const dateHeader = res.headers.get('date')
      if (res.status < 200 || res.status >= 300) {
        return { status: res.status, dateHeader }
      }
      const parsed = JSON.parse(await res.text()) as unknown
      if (!Array.isArray(parsed)) {
        throw new Error('Unexpected Edge TTS voice list response shape')
      }
      const voices = (parsed as RawEdgeVoice[])
        .filter((item) => item && typeof item === 'object' && typeof item.ShortName === 'string')
        .map(normalizeRawVoice)
        .sort((a, b) => a.locale.localeCompare(b.locale) || a.shortName.localeCompare(b.shortName))
      return { status: res.status, dateHeader, voices }
    } finally {
      clearTimeout(timer)
    }
  }

  async getAllVoices(refresh = false): Promise<{ voices: EdgeVoiceInfo[]; cached: boolean }> {
    await this.ensureDiskLoaded()
    const fresh =
      !refresh &&
      this.memoryVoices !== null &&
      this.memoryVoices.length > 0 &&
      this.updatedAt !== null &&
      this.now() - this.updatedAt < VOICE_CACHE_TTL_MS

    if (fresh) {
      return { voices: this.memoryVoices!, cached: true }
    }

    try {
      let result = await this.fetchRemoteOnce()
      if (result.status === 403 && this.drm.adjustFromDateHeader(result.dateHeader)) {
        result = await this.fetchRemoteOnce()
      }
      if (!result.voices) {
        throw new Error(`Edge TTS voice list HTTP ${result.status}`)
      }
      const ts = this.now()
      this.memoryVoices = result.voices
      this.updatedAt = ts
      await this.persistDisk(result.voices, ts)
      return { voices: result.voices, cached: false }
    } catch (error) {
      if (this.memoryVoices && this.memoryVoices.length > 0) {
        return { voices: this.memoryVoices, cached: true }
      }
      throw error
    }
  }

  async list(filter: TtsVoicesFilter = {}): Promise<TtsVoicesResult> {
    const { voices: allVoices, cached } = await this.getAllVoices(Boolean(filter.refresh))
    const { matched, page, offset, locales } = filterVoices(allVoices, filter)
    return {
      total: allVoices.length,
      matched: matched.length,
      count: page.length,
      offset,
      cached,
      locales,
      voices: page
    }
  }

  async cacheStats(): Promise<{
    enabled: boolean
    file: string | null
    entries: number
    updatedAt: string | null
  }> {
    await this.ensureDiskLoaded()
    return {
      enabled: this.cacheFile !== null,
      file: this.cacheFile,
      entries: this.memoryVoices?.length ?? 0,
      updatedAt: this.updatedAt ? new Date(this.updatedAt).toISOString() : null
    }
  }
}
