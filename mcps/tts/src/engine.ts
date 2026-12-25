import { randomBytes } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import WebSocket from 'ws'
import {
  buildWssHeaders,
  EDGE_WSS_URL,
  EdgeDrm,
  MP3_48K_BITRATE_BPS,
  MP3_96K_BITRATE_BPS,
  SEC_MS_GEC_VERSION,
  TICKS_PER_SECOND
} from './drm.js'
import { ticksToMs } from './subtitles.js'
import { EdgeVoiceCatalog } from './voices.js'
import type {
  EdgeTtsEngine,
  EdgeTtsOptions,
  TtsBoundaryEvent,
  TtsBoundaryType,
  TtsOutputFormat,
  TtsStatusResult,
  TtsSynthesisRaw,
  TtsSynthesizeImpl,
  TtsVoicesFilter,
  TtsVoicesResult
} from './types.js'

export const DEFAULT_TTS_VOICE = 'zh-CN-XiaoxiaoNeural'
export const DEFAULT_TTS_FORMAT: TtsOutputFormat = 'audio-24khz-48kbitrate-mono-mp3'
export const SUPPORTED_OUTPUT_FORMATS: readonly TtsOutputFormat[] = [
  'audio-24khz-48kbitrate-mono-mp3',
  'audio-24khz-96kbitrate-mono-mp3',
  'webm-24khz-16bit-mono-opus',
  'ogg-24khz-16bit-mono-opus'
]

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_CHUNK_UTF8_BYTES = 3_600

export function formatToMimeType(format: TtsOutputFormat): string {
  if (format.endsWith('-mp3')) return 'audio/mpeg'
  if (format.startsWith('webm-')) return 'audio/webm'
  if (format.startsWith('ogg-')) return 'audio/ogg'
  return 'application/octet-stream'
}

export function formatToExtension(format: TtsOutputFormat): string {
  if (format.endsWith('-mp3')) return 'mp3'
  if (format.startsWith('webm-')) return 'webm'
  if (format.startsWith('ogg-')) return 'ogg'
  return 'bin'
}

function formatToBitrateBps(format: TtsOutputFormat): number | null {
  if (format === 'audio-24khz-48kbitrate-mono-mp3') return MP3_48K_BITRATE_BPS
  if (format === 'audio-24khz-96kbitrate-mono-mp3') return MP3_96K_BITRATE_BPS
  return null
}

export function normalizeRate(input?: string | number): string {
  if (input === undefined || input === null || input === '') return '+0%'
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) {
      throw new Error('语速倍率必须是大于 0 的数字（例如 1.2 表示 +20%，0.85 表示 -15%）')
    }
    const pct = Math.max(-90, Math.min(200, Math.round((input - 1) * 100)))
    return `${pct >= 0 ? '+' : ''}${pct}%`
  }
  const trimmed = input.trim()
  if (!trimmed) return '+0%'
  if (/^[+-]?\d+(\.\d+)?%$/.test(trimmed)) {
    const val = Math.max(-90, Math.min(200, Math.round(parseFloat(trimmed))))
    return `${val >= 0 ? '+' : ''}${val}%`
  }
  if (/^\d+(\.\d+)?x?$/i.test(trimmed)) {
    const mult = parseFloat(trimmed)
    if (mult > 0 && mult <= 4) {
      const pct = Math.max(-90, Math.min(200, Math.round((mult - 1) * 100)))
      return `${pct >= 0 ? '+' : ''}${pct}%`
    }
  }
  throw new Error(`无效的语速格式：${input}（示例："+20%"、"-15%"、"+0%" 或倍率 1.2）`)
}

export function normalizePitch(input?: string | number): string {
  if (input === undefined || input === null || input === '') return '+0Hz'
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error('语调偏移必须是有效数字（单位 Hz）')
    const hz = Math.max(-100, Math.min(100, Math.round(input)))
    return `${hz >= 0 ? '+' : ''}${hz}Hz`
  }
  const trimmed = input.trim()
  if (!trimmed) return '+0Hz'
  if (/^[+-]?\d+(\.\d+)?Hz$/i.test(trimmed)) {
    const hz = Math.max(-100, Math.min(100, Math.round(parseFloat(trimmed))))
    return `${hz >= 0 ? '+' : ''}${hz}Hz`
  }
  throw new Error(`无效的语调格式：${input}（示例："+10Hz"、"-20Hz"、"+0Hz" 或数字 10）`)
}

export function normalizeVolume(input?: string | number): string {
  if (input === undefined || input === null || input === '') return '+0%'
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) throw new Error('音量偏移必须是有效数字（单位 %）')
    const pct = Math.max(-100, Math.min(100, Math.round(input)))
    return `${pct >= 0 ? '+' : ''}${pct}%`
  }
  const trimmed = input.trim()
  if (!trimmed) return '+0%'
  if (/^[+-]?\d+(\.\d+)?%$/.test(trimmed)) {
    const pct = Math.max(-100, Math.min(100, Math.round(parseFloat(trimmed))))
    return `${pct >= 0 ? '+' : ''}${pct}%`
  }
  throw new Error(`无效的音量格式：${input}（示例："+0%"、"+20%"、"-30%"）`)
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function stripControlChars(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      out += ' '
    } else {
      out += text[i]!
    }
  }
  return out
}

export function splitTextByUtf8Bytes(rawText: string, maxBytes = MAX_CHUNK_UTF8_BYTES): string[] {
  const cleaned = stripControlChars(rawText).trim()
  if (!cleaned) return []

  const chunks: string[] = []
  let remaining = cleaned

  while (remaining.length > 0) {
    if (Buffer.byteLength(remaining, 'utf8') <= maxBytes) {
      chunks.push(remaining)
      break
    }

    // 二分查找不超过 maxBytes 的最大字符切分点
    let low = 1
    let high = remaining.length
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (Buffer.byteLength(remaining.slice(0, mid), 'utf8') <= maxBytes) {
        low = mid
      } else {
        high = mid - 1
      }
    }

    let splitAt = low
    const windowStr = remaining.slice(0, splitAt)
    const minBreak = Math.floor(splitAt * 0.4)

    // 优先按换行 -> 中英文句号 -> 空格切分，避免截断句子或代理对
    const newlineIdx = windowStr.lastIndexOf('\n')
    if (newlineIdx >= minBreak) {
      splitAt = newlineIdx + 1
    } else {
      let punctIdx = -1
      for (let i = windowStr.length - 1; i >= minBreak; i -= 1) {
        if ('。！？.!?；;'.includes(windowStr[i]!)) {
          punctIdx = i + 1
          break
        }
      }
      if (punctIdx >= minBreak) {
        splitAt = punctIdx
      } else {
        const spaceIdx = windowStr.lastIndexOf(' ')
        if (spaceIdx >= minBreak) {
          splitAt = spaceIdx + 1
        }
      }
    }

    // 避免切断 UTF-16 代理对
    if (splitAt > 0 && splitAt < remaining.length) {
      const prevCode = remaining.charCodeAt(splitAt - 1)
      if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
        splitAt -= 1
      }
    }

    const piece = remaining.slice(0, Math.max(1, splitAt)).trim()
    if (piece) chunks.push(piece)
    remaining = remaining.slice(Math.max(1, splitAt)).trim()
  }

  return chunks
}

function dateToEdgeString(): string {
  return `${new Date().toUTCString().replace('GMT', 'GMT+0000 (Coordinated Universal Time)')}`
}

function connectId(): string {
  return randomBytes(16).toString('hex')
}

function buildSpeechConfigMessage(outputFormat: TtsOutputFormat, boundary: TtsBoundaryType): string {
  const sentenceEnabled = boundary === 'SentenceBoundary' ? 'true' : 'false'
  const wordEnabled = boundary === 'WordBoundary' ? 'true' : 'false'
  return (
    `X-Timestamp:${dateToEdgeString()}\r\n` +
    `Content-Type:application/json; charset=utf-8\r\n` +
    `Path:speech.config\r\n\r\n` +
    `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"${sentenceEnabled}","wordBoundaryEnabled":"${wordEnabled}"},"outputFormat":"${outputFormat}"}}}}\r\n`
  )
}

function buildSsmlMessage(params: {
  requestId: string
  voice: string
  rate: string
  pitch: string
  volume: string
  text: string
}): string {
  const ssml =
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
    `<voice name='${escapeXml(params.voice)}'>` +
    `<prosody pitch='${escapeXml(params.pitch)}' rate='${escapeXml(params.rate)}' volume='${escapeXml(params.volume)}'>` +
    `${escapeXml(params.text)}` +
    `</prosody></voice></speak>`
  return (
    `X-RequestId:${params.requestId}\r\n` +
    `Content-Type:application/ssml+xml\r\n` +
    `X-Timestamp:${dateToEdgeString()}Z\r\n` +
    `Path:ssml\r\n\r\n` +
    ssml
  )
}

function isNoProxyHost(host: string): boolean {
  const raw = process.env.no_proxy || process.env.NO_PROXY
  if (!raw) return false
  const target = host.toLowerCase()
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => {
      if (entry === '*') return true
      const clean = entry.replace(/^\./, '')
      return target === clean || target.endsWith(`.${clean}`)
    })
}

function resolveHttpProxyUrl(targetHost: string): URL | null {
  if (isNoProxyHost(targetHost)) return null
  const raw =
    process.env.https_proxy ||
    process.env.HTTPS_PROXY ||
    process.env.http_proxy ||
    process.env.HTTP_PROXY ||
    process.env.all_proxy ||
    process.env.ALL_PROXY
  if (!raw || !/^https?:\/\//i.test(raw.trim())) return null
  try {
    return new URL(raw.trim())
  } catch {
    return null
  }
}

async function createProxyTunnelAgent(
  targetHost: string,
  targetPort: number,
  proxyUrl: URL,
  timeoutMs: number
): Promise<http.Agent> {
  return new Promise((resolve, reject) => {
    const authHeader =
      proxyUrl.username || proxyUrl.password
        ? `Basic ${Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`).toString('base64')}`
        : undefined
    const requestFn = proxyUrl.protocol === 'https:' ? https.request : http.request
    const req = requestFn({
      host: proxyUrl.hostname,
      port: proxyUrl.port ? Number(proxyUrl.port) : proxyUrl.protocol === 'https:' ? 443 : 80,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: {
        Host: `${targetHost}:${targetPort}`,
        ...(authHeader ? { 'Proxy-Authorization': authHeader } : {})
      },
      timeout: timeoutMs
    })

    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        reject(new Error(`HTTP proxy CONNECT failed with status ${res.statusCode}`))
        return
      }
      const tlsSocket = tls.connect({
        socket,
        servername: targetHost
      })
      const agent = new http.Agent()
      ;(agent as unknown as { createConnection: () => tls.TLSSocket }).createConnection = () => tlsSocket
      resolve(agent)
    })

    req.once('timeout', () => {
      req.destroy(new Error('HTTP proxy CONNECT timeout'))
    })
    req.once('error', reject)
    req.end()
  })
}

class EdgeWsStatusError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly dateHeader: string | undefined
  ) {
    super(`Edge TTS WebSocket HTTP ${statusCode}`)
  }
}

async function synthesizeChunkViaWs(params: {
  text: string
  voice: string
  rate: string
  pitch: string
  volume: string
  outputFormat: TtsOutputFormat
  boundary: TtsBoundaryType
  timeoutMs: number
  drm: EdgeDrm
}): Promise<{ audio: Buffer; boundaries: TtsBoundaryEvent[] }> {
  const token = params.drm.generateToken()
  const reqId = connectId()
  const url = `${EDGE_WSS_URL}&ConnectionId=${reqId}&Sec-MS-GEC=${encodeURIComponent(token)}&Sec-MS-GEC-Version=${encodeURIComponent(SEC_MS_GEC_VERSION)}`

  const proxyUrl = resolveHttpProxyUrl('speech.platform.bing.com')
  const agent = proxyUrl
    ? await createProxyTunnelAgent('speech.platform.bing.com', 443, proxyUrl, params.timeoutMs)
    : undefined

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, {
      headers: buildWssHeaders(),
      handshakeTimeout: params.timeoutMs,
      ...(agent ? { agent } : {})
    })

    const audioChunks: Buffer[] = []
    const boundaries: TtsBoundaryEvent[] = []
    let settled = false

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        ws.terminate()
      } catch {
        // ignore
      }
      reject(new Error(`Edge TTS synthesis timed out after ${params.timeoutMs}ms`))
    }, params.timeoutMs)
    timer.unref?.()

    const finish = (err?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws.close()
      } catch {
        // ignore
      }
      try {
        agent?.destroy()
      } catch {
        // ignore
      }
      if (err) {
        reject(err)
      } else {
        resolve({ audio: Buffer.concat(audioChunks), boundaries })
      }
    }

    ws.once('unexpected-response', (_req, res) => {
      const dateHeader = typeof res.headers.date === 'string' ? res.headers.date : undefined
      finish(new EdgeWsStatusError(res.statusCode ?? 0, dateHeader))
    })

    ws.once('error', (err) => {
      finish(err instanceof Error ? err : new Error(String(err)))
    })

    ws.once('open', () => {
      ws.send(buildSpeechConfigMessage(params.outputFormat, params.boundary))
      ws.send(
        buildSsmlMessage({
          requestId: reqId,
          voice: params.voice,
          rate: params.rate,
          pitch: params.pitch,
          volume: params.volume,
          text: params.text
        })
      )
    })

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data as ArrayBuffer)
        if (buf.length < 2) return
        const headerLen = buf.readUInt16BE(0)
        if (2 + headerLen > buf.length) return
        const headerText = buf.subarray(2, 2 + headerLen).toString('utf8')
        if (/Path:\s*audio\b/i.test(headerText)) {
          const payload = buf.subarray(2 + headerLen)
          if (payload.length > 0) audioChunks.push(payload)
        }
        return
      }

      const text = typeof data === 'string' ? data : data.toString('utf8')
      const sep = text.indexOf('\r\n\r\n')
      const headerPart = sep >= 0 ? text.slice(0, sep) : text
      const bodyPart = sep >= 0 ? text.slice(sep + 4) : ''

      if (/Path:\s*turn\.end\b/i.test(headerPart)) {
        finish()
        return
      }

      if (/Path:\s*audio\.metadata\b/i.test(headerPart) && bodyPart.trim()) {
        try {
          const parsed = JSON.parse(bodyPart) as {
            Metadata?: Array<{
              Type?: string
              Data?: {
                Offset?: number
                Duration?: number
                text?: { Text?: string }
              }
            }>
          }
          for (const item of parsed.Metadata ?? []) {
            if (item.Type !== 'WordBoundary' && item.Type !== 'SentenceBoundary') continue
            const textVal = item.Data?.text?.Text
            if (typeof textVal !== 'string' || !textVal.trim()) continue
            boundaries.push({
              type: item.Type,
              offsetTicks: Number(item.Data?.Offset ?? 0),
              durationTicks: Number(item.Data?.Duration ?? 0),
              text: textVal
            })
          }
        } catch {
          // 忽略无法解析的元数据帧
        }
      }
    })

    ws.once('close', () => {
      if (!settled) {
        if (audioChunks.length > 0) {
          finish()
        } else {
          finish(new Error('Edge TTS WebSocket closed before receiving audio'))
        }
      }
    })
  })
}

export function createEdgeTtsEngine(options: EdgeTtsOptions = {}): EdgeTtsEngine {
  const now = options.now ?? (() => Date.now())
  const drm = new EdgeDrm(now)
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const catalog = new EdgeVoiceCatalog(drm, {
    cacheFile: options.voiceCacheFile,
    fetchImpl: options.fetchImpl,
    timeoutMs: Math.min(defaultTimeoutMs, 15_000),
    now
  })

  const synthesizeImpl: TtsSynthesizeImpl =
    options.synthesizeImpl ??
    (async (params) => {
      const chunks = splitTextByUtf8Bytes(params.text)
      if (chunks.length === 0) {
        throw new Error('待合成文本不能为空')
      }

      const audioParts: Buffer[] = []
      const allBoundaries: TtsBoundaryEvent[] = []
      let accumulatedBytes = 0
      let fallbackOffsetTicks = 0
      const bitrate = formatToBitrateBps(params.outputFormat)

      for (const chunkText of chunks) {
        let res: { audio: Buffer; boundaries: TtsBoundaryEvent[] }
        try {
          res = await synthesizeChunkViaWs({
            text: chunkText,
            voice: params.voice,
            rate: params.rate,
            pitch: params.pitch,
            volume: params.volume,
            outputFormat: params.outputFormat,
            boundary: params.boundary,
            timeoutMs: params.timeoutMs,
            drm
          })
        } catch (err) {
          if (err instanceof EdgeWsStatusError && err.statusCode === 403 && drm.adjustFromDateHeader(err.dateHeader)) {
            res = await synthesizeChunkViaWs({
              text: chunkText,
              voice: params.voice,
              rate: params.rate,
              pitch: params.pitch,
              volume: params.volume,
              outputFormat: params.outputFormat,
              boundary: params.boundary,
              timeoutMs: params.timeoutMs,
              drm
            })
          } else {
            throw err
          }
        }

        if (res.audio.length === 0) {
          throw new Error(`未收到音频数据，请检查发音人名称（${params.voice}）或文本内容是否受支持`)
        }

        const chunkOffsetTicks =
          bitrate !== null ? Math.round((accumulatedBytes * 8 * TICKS_PER_SECOND) / bitrate) : fallbackOffsetTicks

        let chunkMaxEndTicks = 0
        for (const ev of res.boundaries) {
          const shiftedOffset = ev.offsetTicks + chunkOffsetTicks
          allBoundaries.push({
            type: ev.type,
            offsetTicks: shiftedOffset,
            durationTicks: ev.durationTicks,
            text: ev.text
          })
          chunkMaxEndTicks = Math.max(chunkMaxEndTicks, ev.offsetTicks + ev.durationTicks)
        }

        audioParts.push(res.audio)
        accumulatedBytes += res.audio.length
        fallbackOffsetTicks += chunkMaxEndTicks
      }

      const audio = Buffer.concat(audioParts)
      const cbrDurationMs = bitrate !== null ? Math.round((audio.length * 8 * 1_000) / bitrate) : 0
      const boundaryEndMs =
        allBoundaries.length > 0
          ? ticksToMs(allBoundaries.reduce((max, item) => Math.max(max, item.offsetTicks + item.durationTicks), 0))
          : 0
      const durationMs = Math.max(cbrDurationMs, boundaryEndMs)

      return {
        audio,
        durationMs,
        boundaries: allBoundaries,
        outputFormat: params.outputFormat,
        mimeType: formatToMimeType(params.outputFormat)
      }
    })

  async function listVoices(filter: TtsVoicesFilter = {}): Promise<TtsVoicesResult> {
    return catalog.list(filter)
  }

  async function synthesize(params: {
    text: string
    voice?: string
    rate?: string | number
    pitch?: string | number
    volume?: string | number
    outputFormat?: TtsOutputFormat
    boundary?: TtsBoundaryType
    timeoutMs?: number
  }): Promise<TtsSynthesisRaw> {
    const voice = params.voice?.trim() || DEFAULT_TTS_VOICE
    const rate = normalizeRate(params.rate)
    const pitch = normalizePitch(params.pitch)
    const volume = normalizeVolume(params.volume)
    const outputFormat = params.outputFormat ?? DEFAULT_TTS_FORMAT
    const boundary = params.boundary ?? 'SentenceBoundary'
    const timeoutMs = params.timeoutMs ?? defaultTimeoutMs

    return synthesizeImpl({
      text: params.text,
      voice,
      rate,
      pitch,
      volume,
      outputFormat,
      boundary,
      timeoutMs
    })
  }

  async function status(): Promise<TtsStatusResult> {
    return {
      provider: 'edge-tts',
      requiresApiKey: false,
      defaultVoice: DEFAULT_TTS_VOICE,
      defaultOutputFormat: DEFAULT_TTS_FORMAT,
      supportedFormats: [...SUPPORTED_OUTPUT_FORMATS],
      prosodyFormats: {
        rate: '"+20%" / "-15%" / "+0%" 或数字倍率（如 1.2 表示 +20%）',
        pitch: '"+10Hz" / "-20Hz" / "+0Hz" 或数字（单位 Hz）',
        volume: '"+0%" / "+20%" / "-30%" 或数字（单位 %）'
      },
      voiceCache: await catalog.cacheStats(),
      clockSkewSeconds: Math.round(drm.clockSkewSeconds * 1000) / 1000
    }
  }

  return { listVoices, synthesize, status }
}

let sharedEngine: EdgeTtsEngine | null = null

export function getSharedEdgeTtsEngine(): EdgeTtsEngine {
  if (!sharedEngine) {
    sharedEngine = createEdgeTtsEngine()
  }
  return sharedEngine
}
