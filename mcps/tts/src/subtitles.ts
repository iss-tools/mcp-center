import { TICKS_PER_SECOND } from './drm.js'
import type { TtsBoundaryEvent, TtsSubtitleCue, TtsSubtitleFormat } from './types.js'

export interface ParsedSrtCue {
  index: number
  startMs: number
  endMs: number
  startTime: string
  endTime: string
  text: string
  speaker?: string
}

export function formatSrtTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms))
  const hours = Math.floor(safe / 3_600_000)
  const minutes = Math.floor((safe % 3_600_000) / 60_000)
  const seconds = Math.floor((safe % 60_000) / 1_000)
  const millis = safe % 1_000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`
}

export function formatVttTimestamp(ms: number): string {
  return formatSrtTimestamp(ms).replace(',', '.')
}

export function ticksToMs(ticks: number): number {
  return Math.max(0, Math.round((ticks / TICKS_PER_SECOND) * 1_000))
}

export function buildCuesFromBoundaries(
  boundaries: readonly TtsBoundaryEvent[],
  options: { wordsPerCue?: number } = {}
): TtsSubtitleCue[] {
  if (boundaries.length === 0) return []
  const isWord = boundaries[0]!.type === 'WordBoundary'
  const wordsPerCue = Math.max(1, Math.min(50, Math.floor(options.wordsPerCue ?? 10)))

  if (!isWord || wordsPerCue === 1) {
    return boundaries
      .filter((item) => item.text.trim().length > 0)
      .map((item, idx) => {
        const startMs = ticksToMs(item.offsetTicks)
        const endMs = Math.max(startMs + 50, ticksToMs(item.offsetTicks + item.durationTicks))
        return {
          index: idx + 1,
          startMs,
          endMs,
          startTime: formatSrtTimestamp(startMs),
          endTime: formatSrtTimestamp(endMs),
          text: item.text.trim()
        }
      })
  }

  const cues: TtsSubtitleCue[] = []
  let buf: TtsBoundaryEvent[] = []

  const flush = (): void => {
    if (buf.length === 0) return
    const first = buf[0]!
    const last = buf[buf.length - 1]!
    const startMs = ticksToMs(first.offsetTicks)
    const endMs = Math.max(startMs + 50, ticksToMs(last.offsetTicks + last.durationTicks))
    const joined = joinWords(buf.map((item) => item.text))
    if (joined) {
      cues.push({
        index: cues.length + 1,
        startMs,
        endMs,
        startTime: formatSrtTimestamp(startMs),
        endTime: formatSrtTimestamp(endMs),
        text: joined
      })
    }
    buf = []
  }

  for (const event of boundaries) {
    if (!event.text.trim()) continue
    buf.push(event)
    const endsSentence = /[。！？.!?\n]$/.test(event.text.trim())
    if (buf.length >= wordsPerCue || endsSentence) {
      flush()
    }
  }
  flush()
  return cues
}

function joinWords(words: readonly string[]): string {
  let out = ''
  for (const raw of words) {
    const word = raw.trim()
    if (!word) continue
    if (!out) {
      out = word
      continue
    }
    const prevIsCjk = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]$/.test(out)
    const currIsCjkOrPunct = /^[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff.,!?;:，。！？；：、]/.test(word)
    out += prevIsCjk || currIsCjkOrPunct ? word : ` ${word}`
  }
  return out
}

export function renderSubtitles(cues: readonly TtsSubtitleCue[], format: TtsSubtitleFormat = 'srt'): string {
  if (format === 'vtt') {
    const blocks = cues.map(
      (cue) => `${formatVttTimestamp(cue.startMs)} --> ${formatVttTimestamp(cue.endMs)}\n${cue.text}`
    )
    return `WEBVTT\n\n${blocks.join('\n\n')}${blocks.length > 0 ? '\n' : ''}`
  }
  const blocks = cues.map(
    (cue, idx) => `${idx + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${cue.text}`
  )
  return `${blocks.join('\n\n')}${blocks.length > 0 ? '\n' : ''}`
}

export function shiftCues(cues: readonly TtsSubtitleCue[], offsetMs: number, startIndex = 1): TtsSubtitleCue[] {
  return cues.map((cue, idx) => {
    const startMs = cue.startMs + offsetMs
    const endMs = cue.endMs + offsetMs
    return {
      index: startIndex + idx,
      startMs,
      endMs,
      startTime: formatSrtTimestamp(startMs),
      endTime: formatSrtTimestamp(endMs),
      text: cue.text
    }
  })
}

const TIMESTAMP_RE =
  /^\s*(?:(\d+):)?(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(?:(\d+):)?(\d{2}):(\d{2})[,.](\d{1,3})(?:\s+.*)?$/

function parseTimestampToMs(h: string | undefined, m: string, s: string, ms: string): number {
  const millis = Number(ms.padEnd(3, '0').slice(0, 3))
  return Number(h ?? '0') * 3_600_000 + Number(m) * 60_000 + Number(s) * 1_000 + millis
}

const SPEAKER_PREFIX_RE = /^\[([^\]]{1,40})\]\s*(.+)$/

export function parseSrt(raw: string): ParsedSrtCue[] {
  const normalized = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
  const blocks = normalized.split(/\n{2,}/)
  const cues: ParsedSrtCue[] = []

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    if (lines.length === 0) continue
    if (lines[0]!.toUpperCase().startsWith('WEBVTT')) continue

    let timeLineIdx = -1
    let match: RegExpMatchArray | null = null
    for (let i = 0; i < Math.min(2, lines.length); i += 1) {
      const m = lines[i]!.match(TIMESTAMP_RE)
      if (m) {
        timeLineIdx = i
        match = m
        break
      }
    }
    if (!match || timeLineIdx < 0) continue

    const textLines = lines.slice(timeLineIdx + 1)
    const rawText = textLines
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .trim()
    if (!rawText) continue

    const startMs = parseTimestampToMs(match[1]!, match[2]!, match[3]!, match[4]!)
    const endMs = parseTimestampToMs(match[5]!, match[6]!, match[7]!, match[8]!)

    let speaker: string | undefined
    let text = rawText
    const speakerMatch = rawText.match(SPEAKER_PREFIX_RE)
    if (speakerMatch) {
      speaker = speakerMatch[1]!.trim()
      text = speakerMatch[2]!.trim()
    }

    cues.push({
      index: cues.length + 1,
      startMs,
      endMs: Math.max(startMs, endMs),
      startTime: formatSrtTimestamp(startMs),
      endTime: formatSrtTimestamp(Math.max(startMs, endMs)),
      text,
      ...(speaker ? { speaker } : {})
    })
  }

  return cues
}
