import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  createEdgeTtsEngine,
  DEFAULT_TTS_FORMAT,
  DEFAULT_TTS_VOICE,
  formatToExtension,
  getSharedEdgeTtsEngine,
  normalizePitch,
  normalizeRate,
  normalizeVolume
} from './engine.js'
import { buildCuesFromBoundaries, formatSrtTimestamp, parseSrt, renderSubtitles, shiftCues } from './subtitles.js'
import type {
  EdgeTtsEngine,
  TtsBatchInput,
  TtsBatchItemResult,
  TtsBatchResult,
  TtsContext,
  TtsFromSrtInput,
  TtsFromSrtResult,
  TtsOutputFormat,
  TtsSpeakInput,
  TtsSpeakResult,
  TtsSrtCueSynthesisResult,
  TtsStatusResult,
  TtsSubtitleCue,
  TtsSubtitleFormat,
  TtsVoicesFilter,
  TtsVoicesResult
} from './types.js'

const MAX_TEXT_CHARS = 50_000
const MAX_BATCH_ITEMS = 50
const MAX_SRT_CUES = 200

function resolveEngine(ctx: TtsContext): EdgeTtsEngine {
  if (ctx.engine) return ctx.engine
  if (ctx.fetchImpl || ctx.synthesizeImpl || ctx.voiceCacheFile !== undefined || ctx.timeoutMs !== undefined) {
    return createEdgeTtsEngine({
      fetchImpl: ctx.fetchImpl,
      synthesizeImpl: ctx.synthesizeImpl,
      voiceCacheFile: ctx.voiceCacheFile,
      timeoutMs: ctx.timeoutMs
    })
  }
  return getSharedEdgeTtsEngine()
}

function isMp3Format(format: TtsOutputFormat): boolean {
  return format.endsWith('-mp3')
}

function replaceExtension(filePath: string, newExt: string): string {
  const ext = path.extname(filePath)
  return ext ? `${filePath.slice(0, -ext.length)}.${newExt}` : `${filePath}.${newExt}`
}

function resolveOutPath(rawPath: string, workspace?: string): string {
  if (path.isAbsolute(rawPath)) return path.resolve(rawPath)
  return path.resolve(workspace ?? process.cwd(), rawPath)
}

function sanitizeFileSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned.slice(0, 64) || 'audio'
}

async function writeBinaryFile(filePath: string, data: Buffer): Promise<string> {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, data)
  return filePath
}

async function writeTextFile(filePath: string, content: string): Promise<string> {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, content, 'utf8')
  return filePath
}

function defaultTempAudioPath(ext: string, prefix = 'edge-tts'): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return path.join(os.tmpdir(), `${prefix}-${Date.now()}-${rand}.${ext}`)
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  const limit = Math.max(1, Math.min(5, Math.floor(concurrency)))
  let cursor = 0

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor
      cursor += 1
      results[idx] = await worker(items[idx]!, idx)
    }
  }

  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next())
  await Promise.all(runners)
  return results
}

export async function ttsVoices(input: TtsVoicesFilter = {}, ctx: TtsContext = {}): Promise<TtsVoicesResult> {
  return resolveEngine(ctx).listVoices(input)
}

export async function ttsSpeak(input: TtsSpeakInput, ctx: TtsContext = {}): Promise<TtsSpeakResult> {
  const text = input.text.trim()
  if (!text) throw new Error('待合成文本不能为空')
  if (text.length > MAX_TEXT_CHARS) {
    throw new Error(`单次文本长度不能超过 ${MAX_TEXT_CHARS} 字符`)
  }

  const voice = input.voice?.trim() || DEFAULT_TTS_VOICE
  const rate = normalizeRate(input.rate)
  const pitch = normalizePitch(input.pitch)
  const volume = normalizeVolume(input.volume)
  const outputFormat: TtsOutputFormat = input.outputFormat ?? DEFAULT_TTS_FORMAT
  const subtitleFormat: TtsSubtitleFormat = input.subtitleFormat ?? 'srt'
  const boundary = input.subtitleBoundary ?? 'SentenceBoundary'
  const includeSubtitles = input.includeSubtitles ?? true

  const raw = await resolveEngine(ctx).synthesize({
    text,
    voice,
    rate,
    pitch,
    volume,
    outputFormat,
    boundary,
    timeoutMs: ctx.timeoutMs
  })

  const ext = formatToExtension(outputFormat)
  const audioPath = input.outputPath
    ? await writeBinaryFile(resolveOutPath(input.outputPath, ctx.workspace), raw.audio)
    : input.returnBase64
      ? null
      : await writeBinaryFile(defaultTempAudioPath(ext), raw.audio)

  const cues = buildCuesFromBoundaries(raw.boundaries, { wordsPerCue: input.wordsPerCue })
  const subtitleText = includeSubtitles || input.subtitlePath ? renderSubtitles(cues, subtitleFormat) : undefined

  let subtitlePath: string | null | undefined
  if (input.subtitlePath && subtitleText !== undefined) {
    subtitlePath = await writeTextFile(resolveOutPath(input.subtitlePath, ctx.workspace), subtitleText)
  }

  return {
    ok: true,
    voice,
    rate,
    pitch,
    volume,
    outputFormat,
    mimeType: raw.mimeType,
    bytes: raw.audio.length,
    durationMs: raw.durationMs,
    audioPath,
    ...(input.returnBase64 ? { audioBase64: raw.audio.toString('base64') } : {}),
    ...(subtitlePath !== undefined ? { subtitlePath } : {}),
    ...(includeSubtitles || input.subtitlePath ? { subtitleFormat } : {}),
    ...(includeSubtitles && subtitleText !== undefined && subtitleFormat === 'srt' ? { srt: subtitleText } : {}),
    ...(includeSubtitles && subtitleText !== undefined && subtitleFormat === 'vtt' ? { vtt: subtitleText } : {}),
    cueCount: cues.length,
    ...(input.includeCues ? { cues } : {})
  }
}

export async function ttsBatch(input: TtsBatchInput, ctx: TtsContext = {}): Promise<TtsBatchResult> {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('items 不能为空')
  }
  if (input.items.length > MAX_BATCH_ITEMS) {
    throw new Error(`单次批量合成最多支持 ${MAX_BATCH_ITEMS} 条`)
  }

  const engine = resolveEngine(ctx)
  const outputFormat: TtsOutputFormat = input.outputFormat ?? DEFAULT_TTS_FORMAT
  if (input.mergeAudio && !isMp3Format(outputFormat)) {
    throw new Error(`mergeAudio 仅支持 MP3 输出格式（当前为 ${outputFormat}），WebM/Ogg 容器不支持二进制直接拼接`)
  }
  const ext = formatToExtension(outputFormat)
  const subtitleFormat: TtsSubtitleFormat = input.subtitleFormat ?? 'srt'
  const boundary = input.subtitleBoundary ?? 'SentenceBoundary'
  const includeSubtitles = input.includeSubtitles ?? true
  const concurrency = input.concurrency ?? 3
  const outputDir = input.outputDir ? resolveOutPath(input.outputDir, ctx.workspace) : undefined

  interface InternalBatchOutcome {
    itemResult: TtsBatchItemResult
    audio?: Buffer
    cues: TtsSubtitleCue[]
  }

  const outcomes = await mapWithConcurrency(
    input.items,
    concurrency,
    async (item, idx): Promise<InternalBatchOutcome> => {
      const id = item.id?.trim() || `item-${idx + 1}`
      const voice = item.voice?.trim() || input.voice?.trim() || DEFAULT_TTS_VOICE
      const rate = normalizeRate(item.rate ?? input.rate)
      const pitch = normalizePitch(item.pitch ?? input.pitch)
      const volume = normalizeVolume(item.volume ?? input.volume)
      const text = item.text.trim()

      if (!text) {
        return {
          itemResult: {
            id,
            ok: false,
            voice,
            rate,
            pitch,
            volume,
            bytes: 0,
            durationMs: 0,
            audioPath: null,
            cueCount: 0,
            error: '文本不能为空'
          },
          cues: []
        }
      }

      if (text.length > MAX_TEXT_CHARS) {
        return {
          itemResult: {
            id,
            ok: false,
            voice,
            rate,
            pitch,
            volume,
            bytes: 0,
            durationMs: 0,
            audioPath: null,
            cueCount: 0,
            error: `单条文本长度不能超过 ${MAX_TEXT_CHARS} 字符`
          },
          cues: []
        }
      }

      try {
        const raw = await engine.synthesize({
          text,
          voice,
          rate,
          pitch,
          volume,
          outputFormat,
          boundary,
          timeoutMs: ctx.timeoutMs
        })

        const targetAudioPath = item.outputPath
          ? resolveOutPath(item.outputPath, ctx.workspace)
          : outputDir
            ? path.join(outputDir, `${String(idx + 1).padStart(2, '0')}-${sanitizeFileSegment(id)}.${ext}`)
            : input.mergeAudio || input.returnBase64
              ? null
              : defaultTempAudioPath(ext, `edge-tts-${sanitizeFileSegment(id)}`)

        const savedAudioPath = targetAudioPath ? await writeBinaryFile(targetAudioPath, raw.audio) : null

        const cues = buildCuesFromBoundaries(raw.boundaries, { wordsPerCue: input.wordsPerCue })
        const subtitleText =
          includeSubtitles || item.subtitlePath || input.writeSubtitles
            ? renderSubtitles(cues, subtitleFormat)
            : undefined

        const targetSubPath = item.subtitlePath
          ? resolveOutPath(item.subtitlePath, ctx.workspace)
          : input.writeSubtitles && savedAudioPath
            ? replaceExtension(savedAudioPath, subtitleFormat)
            : undefined

        const savedSubPath =
          targetSubPath && subtitleText !== undefined ? await writeTextFile(targetSubPath, subtitleText) : undefined

        return {
          itemResult: {
            id,
            ok: true,
            voice,
            rate,
            pitch,
            volume,
            bytes: raw.audio.length,
            durationMs: raw.durationMs,
            audioPath: savedAudioPath,
            ...(input.returnBase64 ? { audioBase64: raw.audio.toString('base64') } : {}),
            ...(savedSubPath ? { subtitlePath: savedSubPath } : {}),
            ...(includeSubtitles && subtitleText !== undefined && subtitleFormat === 'srt'
              ? { srt: subtitleText }
              : {}),
            ...(includeSubtitles && subtitleText !== undefined && subtitleFormat === 'vtt'
              ? { vtt: subtitleText }
              : {}),
            cueCount: cues.length
          },
          audio: raw.audio,
          cues
        }
      } catch (error) {
        return {
          itemResult: {
            id,
            ok: false,
            voice,
            rate,
            pitch,
            volume,
            bytes: 0,
            durationMs: 0,
            audioPath: null,
            cueCount: 0,
            error: error instanceof Error ? error.message : String(error)
          },
          cues: []
        }
      }
    }
  )

  const items = outcomes.map((o) => o.itemResult)
  const succeeded = items.filter((item) => item.ok).length
  const failed = items.length - succeeded
  const totalDurationMs = items.reduce((sum, item) => sum + item.durationMs, 0)

  let mergedAudioPath: string | null | undefined
  let mergedSubtitlePath: string | null | undefined
  let mergedSrt: string | undefined
  let mergedVtt: string | undefined

  if (input.mergeAudio && succeeded > 0) {
    const mergedBuffers: Buffer[] = []
    const mergedCues: TtsSubtitleCue[] = []
    let offsetMs = 0

    for (const outcome of outcomes) {
      if (!outcome.itemResult.ok || !outcome.audio) continue
      mergedBuffers.push(outcome.audio)
      if (outcome.cues.length > 0) {
        mergedCues.push(...shiftCues(outcome.cues, offsetMs, mergedCues.length + 1))
      }
      offsetMs += outcome.itemResult.durationMs
    }

    const mergedBuf = Buffer.concat(mergedBuffers)
    const targetMergedAudio = input.mergedOutputPath
      ? resolveOutPath(input.mergedOutputPath, ctx.workspace)
      : outputDir
        ? path.join(outputDir, `merged.${ext}`)
        : defaultTempAudioPath(ext, 'edge-tts-merged')
    mergedAudioPath = await writeBinaryFile(targetMergedAudio, mergedBuf)

    const mergedSubText = renderSubtitles(mergedCues, subtitleFormat)
    if (subtitleFormat === 'srt') mergedSrt = mergedSubText
    else mergedVtt = mergedSubText

    const targetMergedSub = input.mergedSubtitlePath
      ? resolveOutPath(input.mergedSubtitlePath, ctx.workspace)
      : input.writeSubtitles
        ? replaceExtension(mergedAudioPath, subtitleFormat)
        : undefined
    if (targetMergedSub) {
      mergedSubtitlePath = await writeTextFile(targetMergedSub, mergedSubText)
    }
  }

  return {
    ok: failed === 0,
    total: items.length,
    succeeded,
    failed,
    outputFormat,
    ...(outputDir ? { outputDir } : {}),
    ...(mergedAudioPath !== undefined ? { mergedAudioPath } : {}),
    ...(mergedSubtitlePath !== undefined ? { mergedSubtitlePath } : {}),
    ...(mergedSrt !== undefined ? { mergedSrt } : {}),
    ...(mergedVtt !== undefined ? { mergedVtt } : {}),
    totalDurationMs,
    items
  }
}

export async function ttsFromSrt(input: TtsFromSrtInput, ctx: TtsContext = {}): Promise<TtsFromSrtResult> {
  let rawSrt = input.srtContent?.trim() ?? ''
  if (!rawSrt && input.srtPath?.trim()) {
    const resolvedSrt = resolveOutPath(input.srtPath.trim(), ctx.workspace)
    rawSrt = await readFile(resolvedSrt, 'utf8')
  }
  if (!rawSrt) {
    throw new Error('请提供 srtContent（SRT 字幕文本）或 srtPath（本地 .srt 文件路径）')
  }

  const parsed = parseSrt(rawSrt)
  if (parsed.length === 0) {
    throw new Error('未能从输入中解析出有效的 SRT/VTT 字幕条目')
  }
  if (parsed.length > MAX_SRT_CUES) {
    throw new Error(`单次最多处理 ${MAX_SRT_CUES} 条字幕（当前 ${parsed.length} 条）`)
  }

  const mode = input.mode ?? 'merged'
  const engine = resolveEngine(ctx)
  const outputFormat: TtsOutputFormat = input.outputFormat ?? DEFAULT_TTS_FORMAT
  if (mode === 'merged' && !isMp3Format(outputFormat)) {
    throw new Error(`merged 模式仅支持 MP3 输出格式（当前为 ${outputFormat}），WebM/Ogg 容器不支持二进制直接拼接`)
  }
  const ext = formatToExtension(outputFormat)
  const defaultVoice = input.voice?.trim() || DEFAULT_TTS_VOICE
  const rate = normalizeRate(input.rate)
  const pitch = normalizePitch(input.pitch)
  const volume = normalizeVolume(input.volume)
  const concurrency = input.concurrency ?? 3
  const outputDir =
    mode === 'per_cue'
      ? input.outputDir
        ? resolveOutPath(input.outputDir, ctx.workspace)
        : path.join(os.tmpdir(), `edge-tts-srt-${Date.now()}`)
      : undefined

  interface CueOutcome {
    cueResult: TtsSrtCueSynthesisResult
    audio?: Buffer
  }

  const outcomes = await mapWithConcurrency(parsed, concurrency, async (cue): Promise<CueOutcome> => {
    const voice = (cue.speaker && input.voiceMap?.[cue.speaker]?.trim()) || defaultVoice
    const originalDurationMs = Math.max(0, cue.endMs - cue.startMs)
    try {
      const raw = await engine.synthesize({
        text: cue.text,
        voice,
        rate,
        pitch,
        volume,
        outputFormat,
        boundary: 'SentenceBoundary',
        timeoutMs: ctx.timeoutMs
      })
      let audioPath: string | null | undefined
      if (mode === 'per_cue' && outputDir) {
        const fileName = `cue-${String(cue.index).padStart(3, '0')}.${ext}`
        audioPath = await writeBinaryFile(path.join(outputDir, fileName), raw.audio)
      }
      return {
        cueResult: {
          index: cue.index,
          originalStart: cue.startTime,
          originalEnd: cue.endTime,
          originalDurationMs,
          synthesizedDurationMs: raw.durationMs,
          ...(cue.speaker ? { speaker: cue.speaker } : {}),
          voice,
          text: cue.text,
          bytes: raw.audio.length,
          ...(audioPath !== undefined ? { audioPath } : {}),
          ok: true
        },
        audio: raw.audio
      }
    } catch (error) {
      return {
        cueResult: {
          index: cue.index,
          originalStart: cue.startTime,
          originalEnd: cue.endTime,
          originalDurationMs,
          synthesizedDurationMs: 0,
          ...(cue.speaker ? { speaker: cue.speaker } : {}),
          voice,
          text: cue.text,
          bytes: 0,
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  })

  const cues = outcomes.map((o) => o.cueResult)
  const succeeded = cues.filter((item) => item.ok).length
  const failed = cues.length - succeeded
  const totalDurationMs = cues.reduce((sum, item) => sum + item.synthesizedDurationMs, 0)

  let audioPath: string | null | undefined
  let audioBase64: string | undefined
  let subtitlePath: string | null | undefined
  let realignedSrt: string | undefined

  if (mode === 'merged' && succeeded > 0) {
    const buffers: Buffer[] = []
    const realignedCues: TtsSubtitleCue[] = []
    let cursorMs = 0

    for (const outcome of outcomes) {
      if (!outcome.cueResult.ok || !outcome.audio) continue
      const startMs = cursorMs
      const endMs = cursorMs + Math.max(50, outcome.cueResult.synthesizedDurationMs)
      buffers.push(outcome.audio)
      realignedCues.push({
        index: realignedCues.length + 1,
        startMs,
        endMs,
        startTime: formatSrtTimestamp(startMs),
        endTime: formatSrtTimestamp(endMs),
        text: outcome.cueResult.text
      })
      cursorMs = endMs
    }

    const merged = Buffer.concat(buffers)
    if (input.returnBase64) {
      audioBase64 = merged.toString('base64')
    }
    if (input.outputPath) {
      audioPath = await writeBinaryFile(resolveOutPath(input.outputPath, ctx.workspace), merged)
    } else if (!input.returnBase64) {
      audioPath = await writeBinaryFile(defaultTempAudioPath(ext, 'edge-tts-srt'), merged)
    } else {
      audioPath = null
    }

    realignedSrt = renderSubtitles(realignedCues, 'srt')
    if (input.subtitlePath) {
      subtitlePath = await writeTextFile(resolveOutPath(input.subtitlePath, ctx.workspace), realignedSrt)
    }
  }

  return {
    ok: failed === 0,
    mode,
    cueCount: cues.length,
    succeeded,
    failed,
    outputFormat,
    totalDurationMs,
    ...(audioPath !== undefined ? { audioPath } : {}),
    ...(audioBase64 !== undefined ? { audioBase64 } : {}),
    ...(outputDir ? { outputDir } : {}),
    ...(subtitlePath !== undefined ? { subtitlePath } : {}),
    ...(realignedSrt !== undefined ? { realignedSrt } : {}),
    cues
  }
}

export async function ttsStatus(_input: Record<string, never> = {}, ctx: TtsContext = {}): Promise<TtsStatusResult> {
  return resolveEngine(ctx).status()
}
