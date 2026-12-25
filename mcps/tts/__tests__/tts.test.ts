import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  createEdgeTtsEngine,
  EdgeDrm,
  generateSecMsGecV2,
  normalizePitch,
  normalizeRate,
  normalizeVolume,
  parseSrt,
  splitTextByUtf8Bytes,
  ttsBatch,
  ttsFromSrt,
  ttsSpeak,
  ttsStatus,
  ttsToolMap,
  ttsToolsSchema,
  ttsVoices,
  type RawEdgeVoice,
  type TtsContext,
  type TtsFetchLike,
  type TtsSynthesizeImpl
} from '../src/index.js'

const MOCK_VOICES: RawEdgeVoice[] = [
  {
    Name: 'Microsoft Server Speech Text to Speech Voice (zh-CN, XiaoxiaoNeural)',
    ShortName: 'zh-CN-XiaoxiaoNeural',
    Gender: 'Female',
    Locale: 'zh-CN',
    SuggestedCodec: 'audio-24khz-48kbitrate-mono-mp3',
    FriendlyName: 'Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)',
    Status: 'GA',
    VoiceTag: {
      ContentCategories: ['News', 'Novel'],
      VoicePersonalities: ['Warm']
    }
  },
  {
    Name: 'Microsoft Server Speech Text to Speech Voice (zh-CN, YunxiNeural)',
    ShortName: 'zh-CN-YunxiNeural',
    Gender: 'Male',
    Locale: 'zh-CN',
    SuggestedCodec: 'audio-24khz-48kbitrate-mono-mp3',
    FriendlyName: 'Microsoft Yunxi Online (Natural) - Chinese (Mainland)',
    Status: 'GA',
    VoiceTag: {
      ContentCategories: ['Novel'],
      VoicePersonalities: ['Lively', 'Sunshine']
    }
  },
  {
    Name: 'Microsoft Server Speech Text to Speech Voice (en-US, EmmaMultilingualNeural)',
    ShortName: 'en-US-EmmaMultilingualNeural',
    Gender: 'Female',
    Locale: 'en-US',
    SuggestedCodec: 'audio-24khz-48kbitrate-mono-mp3',
    FriendlyName: 'Microsoft EmmaMultilingual Online (Natural) - English (United States)',
    Status: 'GA',
    VoiceTag: {
      ContentCategories: ['Conversation', 'Copilot'],
      VoicePersonalities: ['Cheerful', 'Clear', 'Conversational']
    }
  },
  {
    Name: 'Microsoft Server Speech Text to Speech Voice (ja-JP, NanamiNeural)',
    ShortName: 'ja-JP-NanamiNeural',
    Gender: 'Female',
    Locale: 'ja-JP',
    SuggestedCodec: 'audio-24khz-48kbitrate-mono-mp3',
    FriendlyName: 'Microsoft Nanami Online (Natural) - Japanese (Japan)',
    Status: 'GA',
    VoiceTag: {
      ContentCategories: ['General'],
      VoicePersonalities: ['Friendly', 'Positive']
    }
  }
]

function makeMockFetch(voices: RawEdgeVoice[] = MOCK_VOICES): { fetchImpl: TtsFetchLike; calls: () => number } {
  let count = 0
  const fetchImpl: TtsFetchLike = async () => {
    count += 1
    return {
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify(voices)
    }
  }
  return { fetchImpl, calls: () => count }
}

function makeMockSynth(): {
  synthesizeImpl: TtsSynthesizeImpl
  recorded: Array<{ text: string; voice: string; rate: string; pitch: string; volume: string }>
} {
  const recorded: Array<{ text: string; voice: string; rate: string; pitch: string; volume: string }> = []
  const synthesizeImpl: TtsSynthesizeImpl = async (params) => {
    recorded.push({
      text: params.text,
      voice: params.voice,
      rate: params.rate,
      pitch: params.pitch,
      volume: params.volume
    })
    const audio = Buffer.from(`MP3:${params.voice}:${params.text}`, 'utf8')
    const isWord = params.boundary === 'WordBoundary'
    const words = params.text.split(/\s+/).filter(Boolean)
    const boundaries = isWord
      ? words.map((word, idx) => ({
          type: 'WordBoundary' as const,
          offsetTicks: idx * 3_000_000,
          durationTicks: 2_500_000,
          text: word
        }))
      : [
          {
            type: 'SentenceBoundary' as const,
            offsetTicks: 500_000,
            durationTicks: 12_000_000,
            text: params.text
          }
        ]
    return {
      audio,
      durationMs: 1_250,
      boundaries,
      outputFormat: params.outputFormat,
      mimeType: 'audio/mpeg'
    }
  }
  return { synthesizeImpl, recorded }
}

describe('@iss-ai/mcp-center-mcp-tts', () => {
  it('generates deterministic v2 Sec-MS-GEC tokens with 5-minute window alignment and clock skew adjustment', () => {
    const t0 = generateSecMsGecV2(1_760_352_000)
    const t1 = generateSecMsGecV2(1_760_352_299)
    const t2 = generateSecMsGecV2(1_760_352_300)

    expect(t0).toMatch(/^[0-9A-F]{16}-[0-9A-F]{64}$/)
    expect(t0).toBe(t1)
    expect(t0).not.toBe(t2)

    const drm = new EdgeDrm(() => 1_760_352_000_000)
    const adjusted = drm.adjustFromDateHeader('Tue, 13 Oct 2026 10:45:00 GMT')
    expect(adjusted).toBe(true)
    expect(Math.abs(drm.clockSkewSeconds)).toBeGreaterThan(0)
  })

  it('normalizes rate, pitch, volume and splits long UTF-8 text safely', () => {
    expect(normalizeRate('+20%')).toBe('+20%')
    expect(normalizeRate('-15%')).toBe('-15%')
    expect(normalizeRate(1.25)).toBe('+25%')
    expect(normalizeRate(0.8)).toBe('-20%')
    expect(normalizePitch('+10Hz')).toBe('+10Hz')
    expect(normalizePitch(-12)).toBe('-12Hz')
    expect(normalizeVolume('-30%')).toBe('-30%')
    expect(normalizeVolume(15)).toBe('+15%')

    const longText = `${'你好世界，这是一段用于分片测试的中文句子。'.repeat(200)}`
    const chunks = splitTextByUtf8Bytes(longText, 512)
    expect(chunks.length).toBeGreaterThan(3)
    for (const chunk of chunks) {
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(512)
    }
  })

  it('lists and filters voices with disk caching', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-tts-voices-'))
    const cacheFile = path.join(tmpDir, 'voices.json')
    const mock = makeMockFetch()
    const ctx: TtsContext = { fetchImpl: mock.fetchImpl, voiceCacheFile: cacheFile }

    const all = await ttsVoices({}, ctx)
    expect(all.total).toBe(4)
    expect(all.matched).toBe(4)
    expect(all.cached).toBe(false)
    expect(all.locales['zh-CN']).toBe(2)
    expect(z.object(ttsToolsSchema.tts_voices.outputShape).safeParse(all).success).toBe(true)

    const zhFemale = await ttsVoices({ locale: 'zh', gender: 'Female', personality: 'warm' }, ctx)
    expect(zhFemale.matched).toBe(1)
    expect(zhFemale.voices[0]?.shortName).toBe('zh-CN-XiaoxiaoNeural')
    expect(zhFemale.cached).toBe(true)
    expect(mock.calls()).toBe(1)

    const multi = await ttsVoices({ multilingual: true }, ctx)
    expect(multi.matched).toBe(1)
    expect(multi.voices[0]?.shortName).toBe('en-US-EmmaMultilingualNeural')

    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('synthesizes single audio with prosody, SRT/VTT subtitles, and file output', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-tts-speak-'))
    const synth = makeMockSynth()
    const ctx: TtsContext = {
      workspace: tmpDir,
      synthesizeImpl: synth.synthesizeImpl,
      voiceCacheFile: null
    }

    const res = await ttsSpeak(
      {
        text: 'Hello world from Edge TTS',
        voice: 'en-US-EmmaMultilingualNeural',
        rate: 1.2,
        pitch: -10,
        volume: '+5%',
        outputPath: 'out/hello.mp3',
        subtitlePath: 'out/hello.srt',
        subtitleBoundary: 'WordBoundary',
        wordsPerCue: 3,
        includeCues: true,
        returnBase64: true
      },
      ctx
    )

    expect(res.ok).toBe(true)
    expect(res.rate).toBe('+20%')
    expect(res.pitch).toBe('-10Hz')
    expect(res.volume).toBe('+5%')
    expect(res.audioPath).toBe(path.join(tmpDir, 'out', 'hello.mp3'))
    expect(res.subtitlePath).toBe(path.join(tmpDir, 'out', 'hello.srt'))
    expect(res.srt).toContain('00:00:00,000 -->')
    expect(res.cueCount).toBe(2)
    expect(res.audioBase64).toBeTruthy()
    expect(z.object(ttsToolsSchema.tts_speak.outputShape).safeParse(res).success).toBe(true)

    const srtFile = await fs.readFile(res.subtitlePath!, 'utf8')
    expect(srtFile).toBe(res.srt)
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('synthesizes batch items with per-item overrides, outputDir, and merged audio + SRT', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-tts-batch-'))
    const synth = makeMockSynth()
    const ctx: TtsContext = {
      workspace: tmpDir,
      synthesizeImpl: synth.synthesizeImpl,
      voiceCacheFile: null
    }

    const res = await ttsBatch(
      {
        items: [
          { id: 'intro', text: '第一句旁白', voice: 'zh-CN-XiaoxiaoNeural', rate: '+10%' },
          { id: 'reply', text: '第二句对话', voice: 'zh-CN-YunxiNeural', pitch: '-5Hz' }
        ],
        outputDir: 'batch',
        writeSubtitles: true,
        mergeAudio: true,
        concurrency: 2
      },
      ctx
    )

    expect(res.ok).toBe(true)
    expect(res.succeeded).toBe(2)
    expect(res.failed).toBe(0)
    expect(res.mergedAudioPath).toBe(path.join(tmpDir, 'batch', 'merged.mp3'))
    expect(res.mergedSubtitlePath).toBe(path.join(tmpDir, 'batch', 'merged.srt'))
    expect(res.mergedSrt).toContain('第一句旁白')
    expect(res.mergedSrt).toContain('第二句对话')
    expect(res.totalDurationMs).toBe(2_500)
    expect(z.object(ttsToolsSchema.tts_batch.outputShape).safeParse(res).success).toBe(true)

    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('parses SRT input and synthesizes dubbed audio with speaker voice mapping', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-tts-srt-'))
    const synth = makeMockSynth()
    const ctx: TtsContext = {
      workspace: tmpDir,
      synthesizeImpl: synth.synthesizeImpl,
      voiceCacheFile: null
    }

    const srt = [
      '1',
      '00:00:00,000 --> 00:00:02,000',
      '[旁白] 欢迎来到工具中心',
      '',
      '2',
      '00:00:02,500 --> 00:00:04,500',
      '[助手] 支持多音色字幕配音'
    ].join('\n')

    const parsed = parseSrt(srt)
    expect(parsed).toHaveLength(2)
    expect(parsed[0]?.speaker).toBe('旁白')

    const res = await ttsFromSrt(
      {
        srtContent: srt,
        mode: 'merged',
        voiceMap: {
          旁白: 'zh-CN-YunxiNeural',
          助手: 'zh-CN-XiaoxiaoNeural'
        },
        outputPath: 'dub/final.mp3',
        subtitlePath: 'dub/realigned.srt'
      },
      ctx
    )

    expect(res.ok).toBe(true)
    expect(res.cueCount).toBe(2)
    expect(res.cues[0]?.voice).toBe('zh-CN-YunxiNeural')
    expect(res.cues[1]?.voice).toBe('zh-CN-XiaoxiaoNeural')
    expect(res.audioPath).toBe(path.join(tmpDir, 'dub', 'final.mp3'))
    expect(res.realignedSrt).toContain('欢迎来到工具中心')
    expect(res.realignedSrt).toContain('支持多音色字幕配音')
    expect(z.object(ttsToolsSchema.tts_from_srt.outputShape).safeParse(res).success).toBe(true)

    const st = await ttsStatus({}, ctx)
    expect(st.provider).toBe('edge-tts')
    expect(z.object(ttsToolsSchema.tts_status.outputShape).safeParse(st).success).toBe(true)
    expect(Object.keys(ttsToolMap)).toEqual(['tts_voices', 'tts_speak', 'tts_batch', 'tts_from_srt', 'tts_status'])

    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('respects includeSubtitles=false, rejects non-MP3 merges, parses MM:SS.mmm VTT, and reuses shared engine', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-tts-edge-'))
    const mockFetch = makeMockFetch()
    const synth = makeMockSynth()
    const engine = createEdgeTtsEngine({
      fetchImpl: mockFetch.fetchImpl,
      synthesizeImpl: synth.synthesizeImpl,
      voiceCacheFile: null
    })
    const ctx: TtsContext = { workspace: tmpDir, engine }

    await ttsVoices({}, ctx)
    const second = await ttsVoices({}, ctx)
    expect(second.cached).toBe(true)
    expect(mockFetch.calls()).toBe(1)

    const speak = await ttsSpeak(
      {
        text: '静默返回字幕测试',
        includeSubtitles: false,
        subtitlePath: 'v1.0/sub.srt',
        outputPath: 'v1.0/audio.mp3'
      },
      ctx
    )
    expect(speak.srt).toBeUndefined()
    expect(speak.subtitlePath).toBe(path.join(tmpDir, 'v1.0', 'sub.srt'))
    expect(await fs.readFile(speak.subtitlePath!, 'utf8')).toContain('静默返回字幕测试')

    await expect(
      ttsBatch({ items: [{ text: 'a' }], mergeAudio: true, outputFormat: 'webm-24khz-16bit-mono-opus' }, ctx)
    ).rejects.toThrow(/MP3/)

    const vtt = 'WEBVTT\n\n00:01.200 --> 00:02.800\n无小时段测试'
    const parsedVtt = parseSrt(vtt)
    expect(parsedVtt).toHaveLength(1)
    expect(parsedVtt[0]?.startMs).toBe(1_200)
    expect(parsedVtt[0]?.endMs).toBe(2_800)

    await expect(
      ttsFromSrt({ srtContent: vtt, mode: 'merged', outputFormat: 'ogg-24khz-16bit-mono-opus' }, ctx)
    ).rejects.toThrow(/MP3/)

    await fs.rm(tmpDir, { recursive: true, force: true })
  })
})
