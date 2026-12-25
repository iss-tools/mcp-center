import type { ToolCallResponse } from '@/types'

export interface ToolResultRecord {
  id: number
  at: string
  target: string
  tool: string
  args: string
  ok: boolean
  durationMs: number
  text: string
  data: unknown
  rawResult: ToolCallResponse['result']
}

export interface CopyableField {
  path: string
  copyValue: string
  preview: string
  kind: 'string' | 'number' | 'boolean' | 'array' | 'object' | 'null'
}

export function extractCallPayload(result: ToolCallResponse['result']): { text: string; data: unknown } {
  const contents = result.content ?? []
  const text = contents
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text ?? '')
    .join('\n')

  if (result.structuredContent !== undefined) {
    return { text, data: result.structuredContent }
  }

  const trimmed = text.trim()
  if (trimmed) {
    try {
      return { text, data: JSON.parse(trimmed) }
    } catch {
      // Plain text response; leave data undefined.
    }
  }
  return { text, data: undefined }
}

function kindOf(value: unknown): CopyableField['kind'] {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'object') return 'object'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'boolean'
  return 'string'
}

function toCopyValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

export function formatValuePreview(value: unknown, maxLen = 72): string {
  let raw: string
  if (typeof value === 'string') {
    raw = value
  } else if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    raw = String(value)
  } else if (Array.isArray(value)) {
    raw = `[${value.length} items]`
  } else {
    const keys = Object.keys(value as Record<string, unknown>)
    raw = `{${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''}}`
  }
  const singleLine = raw.replace(/\s+/g, ' ').trim()
  return singleLine.length > maxLen ? `${singleLine.slice(0, maxLen - 1)}…` : singleLine
}

const SIMPLE_IDENT = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/

function joinPath(base: string, key: string): string {
  if (!base) return SIMPLE_IDENT.test(key) ? key : `[${JSON.stringify(key)}]`
  return SIMPLE_IDENT.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`
}

export function extractCopyableFields(
  record: ToolResultRecord,
  options?: { maxDepth?: number; maxItems?: number; maxArraySample?: number }
): CopyableField[] {
  const maxDepth = options?.maxDepth ?? 4
  const maxItems = options?.maxItems ?? 60
  const maxArraySample = options?.maxArraySample ?? 5
  const fields: CopyableField[] = []

  const push = (path: string, value: unknown) => {
    if (fields.length >= maxItems) return
    fields.push({
      path,
      copyValue: toCopyValue(value),
      preview: formatValuePreview(value),
      kind: kindOf(value)
    })
  }

  const walk = (value: unknown, path: string, depth: number) => {
    if (fields.length >= maxItems || depth > maxDepth || value === undefined) return
    if (value === null || typeof value !== 'object') {
      if (path) push(path, value)
      return
    }
    if (Array.isArray(value)) {
      const count = Math.min(value.length, maxArraySample)
      for (let idx = 0; idx < count; idx += 1) {
        walk(value[idx], `${path}[${idx}]`, depth + 1)
      }
      return
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (fields.length >= maxItems) break
      walk(child, joinPath(path, key), depth + 1)
    }
  }

  if (record.data !== undefined && record.data !== null && typeof record.data === 'object') {
    walk(record.data, '', 0)
  }

  return fields
}

export interface AudioPreviewItem {
  id: string
  label: string
  src: string
  downloadUrl: string
  downloadName: string
  mimeType: string
  durationMs?: number
  bytes?: number
  voice?: string
  filePath?: string
}

export interface SubtitlePreviewItem {
  id: string
  label: string
  format: 'srt' | 'vtt'
  content: string
  downloadName: string
  filePath?: string
}

const AUDIO_EXT_RE = /\.(mp3|webm|ogg|opus|wav|m4a|aac|flac|aiff|aif)$/i

function mimeFromAudioPath(filePath: string, fallback = 'audio/mpeg'): string {
  const m = AUDIO_EXT_RE.exec(filePath)
  if (!m) return fallback
  const ext = m[1]!.toLowerCase()
  if (ext === 'mp3') return 'audio/mpeg'
  if (ext === 'webm') return 'audio/webm'
  if (ext === 'ogg') return 'audio/ogg'
  if (ext === 'opus') return 'audio/opus'
  if (ext === 'wav') return 'audio/wav'
  if (ext === 'm4a') return 'audio/mp4'
  if (ext === 'aac') return 'audio/aac'
  if (ext === 'flac') return 'audio/flac'
  if (ext === 'aiff' || ext === 'aif') return 'audio/aiff'
  return fallback
}

function baseNameOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return idx >= 0 ? filePath.slice(idx + 1) : filePath
}

function buildMediaUrl(apiBase: string, filePath: string, download = false): string {
  const cleanBase = apiBase.replace(/\/+$/, '')
  return `${cleanBase}/api/tools/media?path=${encodeURIComponent(filePath)}${download ? '&download=1' : ''}`
}

function mimeFromFormat(format: unknown): string {
  if (typeof format !== 'string') return 'audio/mpeg'
  if (format.endsWith('-mp3')) return 'audio/mpeg'
  if (format.startsWith('webm-')) return 'audio/webm'
  if (format.startsWith('ogg-')) return 'audio/ogg'
  return 'audio/mpeg'
}

export function extractAudioItems(result: ToolCallResponse['result'], apiBase: string): AudioPreviewItem[] {
  const items: AudioPreviewItem[] = []
  const seen = new Set<string>()
  const push = (item: AudioPreviewItem) => {
    const key = item.filePath || `${item.id}:${item.src.length}:${item.src.slice(0, 64)}`
    if (seen.has(key)) return
    seen.add(key)
    items.push(item)
  }

  const contents = result.content ?? []
  contents.forEach((block, idx) => {
    const b = block as { type?: string; data?: string; mimeType?: string }
    if (b.type === 'audio' && typeof b.data === 'string' && b.data.length > 0) {
      const mimeType = b.mimeType || 'audio/mpeg'
      const ext = mimeType.split('/')[1]?.split(';')[0] || 'mp3'
      const src = `data:${mimeType};base64,${b.data}`
      push({
        id: `mcp-audio-${idx}`,
        label: `audio-${idx + 1}.${ext}`,
        src,
        downloadUrl: src,
        downloadName: `audio-${idx + 1}.${ext}`,
        mimeType
      })
    }
  })

  const { data } = extractCallPayload(result)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return items
  const record = data as Record<string, unknown>
  const defaultMime =
    typeof record.mimeType === 'string' && record.mimeType.startsWith('audio/')
      ? record.mimeType
      : mimeFromFormat(record.outputFormat)

  const addFromRecord = (obj: Record<string, unknown>, id: string, fallbackLabel: string) => {
    if (obj.ok === false) return
    const voice = typeof obj.voice === 'string' ? obj.voice : undefined
    const durationMs =
      typeof obj.durationMs === 'number'
        ? obj.durationMs
        : typeof obj.synthesizedDurationMs === 'number'
          ? obj.synthesizedDurationMs
          : undefined
    const bytes = typeof obj.bytes === 'number' ? obj.bytes : undefined
    const filePath =
      typeof obj.audioPath === 'string' && obj.audioPath.trim()
        ? obj.audioPath.trim()
        : typeof obj.mergedAudioPath === 'string' && obj.mergedAudioPath.trim()
          ? obj.mergedAudioPath.trim()
          : typeof obj.outputPath === 'string' && AUDIO_EXT_RE.test(obj.outputPath.trim())
            ? obj.outputPath.trim()
            : undefined

    const base64 =
      typeof obj.audioBase64 === 'string' && obj.audioBase64.trim()
        ? obj.audioBase64.trim()
        : typeof obj.base64 === 'string' && typeof obj.mimeType === 'string' && obj.mimeType.startsWith('audio/')
          ? obj.base64.trim()
          : undefined

    const dataUri = typeof obj.dataUri === 'string' && obj.dataUri.startsWith('data:audio/') ? obj.dataUri : undefined

    const mimeType = filePath
      ? mimeFromAudioPath(filePath, defaultMime)
      : typeof obj.mimeType === 'string' && obj.mimeType.startsWith('audio/')
        ? obj.mimeType
        : defaultMime

    const ext = mimeType === 'audio/mpeg' ? 'mp3' : mimeType.split('/')[1]?.split(';')[0] || 'mp3'
    const downloadName = filePath ? baseNameOf(filePath) : `${fallbackLabel}.${ext}`

    if (filePath) {
      push({
        id,
        label: voice ? `${downloadName} · ${voice}` : downloadName,
        src: buildMediaUrl(apiBase, filePath, false),
        downloadUrl: buildMediaUrl(apiBase, filePath, true),
        downloadName,
        mimeType,
        durationMs,
        bytes,
        voice,
        filePath
      })
    } else if (dataUri || base64) {
      const src = dataUri ?? `data:${mimeType};base64,${base64}`
      push({
        id,
        label: voice ? `${fallbackLabel} · ${voice}` : fallbackLabel,
        src,
        downloadUrl: src,
        downloadName,
        mimeType,
        durationMs,
        bytes,
        voice
      })
    }
  }

  // 合并音频优先展示在最前面
  if (typeof record.mergedAudioPath === 'string' && record.mergedAudioPath.trim()) {
    addFromRecord(
      {
        mergedAudioPath: record.mergedAudioPath,
        durationMs: record.totalDurationMs,
        outputFormat: record.outputFormat
      },
      'merged',
      'merged'
    )
  }

  // 单条音频
  if (
    typeof record.audioPath === 'string' ||
    typeof record.audioBase64 === 'string' ||
    typeof record.dataUri === 'string' ||
    typeof record.base64 === 'string' ||
    (typeof record.outputPath === 'string' && AUDIO_EXT_RE.test(record.outputPath))
  ) {
    addFromRecord(record, 'single', 'audio')
  }

  // 批量条目音频
  if (Array.isArray(record.items)) {
    record.items.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return
      const item = entry as Record<string, unknown>
      const itemId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `item-${idx + 1}`
      addFromRecord(item, `item-${idx}`, itemId)
    })
  }

  // SRT 按条拆分音频
  if (Array.isArray(record.cues)) {
    record.cues.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return
      const cue = entry as Record<string, unknown>
      if (typeof cue.audioPath !== 'string' || !cue.audioPath.trim()) return
      const label = `cue-${String(cue.index ?? idx + 1).padStart(3, '0')}`
      addFromRecord(cue, `cue-${idx}`, label)
    })
  }

  return items
}

export function extractSubtitleItems(result: ToolCallResponse['result']): SubtitlePreviewItem[] {
  const { data } = extractCallPayload(result)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  const record = data as Record<string, unknown>
  const out: SubtitlePreviewItem[] = []

  const candidates: Array<{ key: string; format: 'srt' | 'vtt'; label: string; pathKey?: string }> = [
    { key: 'mergedSrt', format: 'srt', label: 'merged.srt', pathKey: 'mergedSubtitlePath' },
    { key: 'mergedVtt', format: 'vtt', label: 'merged.vtt', pathKey: 'mergedSubtitlePath' },
    { key: 'realignedSrt', format: 'srt', label: 'realigned.srt', pathKey: 'subtitlePath' },
    { key: 'srt', format: 'srt', label: 'subtitles.srt', pathKey: 'subtitlePath' },
    { key: 'vtt', format: 'vtt', label: 'subtitles.vtt', pathKey: 'subtitlePath' }
  ]

  for (const c of candidates) {
    const val = record[c.key]
    if (typeof val === 'string' && val.trim()) {
      const filePath =
        c.pathKey && typeof record[c.pathKey] === 'string' && (record[c.pathKey] as string).trim()
          ? (record[c.pathKey] as string).trim()
          : undefined
      out.push({
        id: c.key,
        label: filePath ? baseNameOf(filePath) : c.label,
        format: c.format,
        content: val,
        downloadName: filePath ? baseNameOf(filePath) : c.label,
        filePath
      })
    }
  }

  return out
}
