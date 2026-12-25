import { z } from 'zod'
import { ttsBatch, ttsFromSrt, ttsSpeak, ttsStatus, ttsVoices } from './actions.js'
import type { TtsContext } from './types.js'

const outputFormatSchema = z.enum([
  'audio-24khz-48kbitrate-mono-mp3',
  'audio-24khz-96kbitrate-mono-mp3',
  'webm-24khz-16bit-mono-opus',
  'ogg-24khz-16bit-mono-opus'
])

const prosodyValueSchema = z.union([z.string(), z.number()])
const subtitleFormatSchema = z.enum(['srt', 'vtt'])
const boundaryTypeSchema = z.enum(['SentenceBoundary', 'WordBoundary'])

const voiceInfoSchema = z.object({
  shortName: z.string(),
  name: z.string(),
  friendlyName: z.string(),
  locale: z.string(),
  language: z.string(),
  gender: z.string(),
  contentCategories: z.array(z.string()),
  voicePersonalities: z.array(z.string()),
  status: z.string(),
  suggestedCodec: z.string(),
  multilingual: z.boolean()
})

const subtitleCueSchema = z.object({
  index: z.number(),
  startMs: z.number(),
  endMs: z.number(),
  startTime: z.string(),
  endTime: z.string(),
  text: z.string()
})

const batchItemInputSchema = z.object({
  id: z.string().optional().describe('条目 ID（用于结果关联与输出文件命名）'),
  text: z.string().min(1).describe('该条待合成文本'),
  voice: z.string().optional().describe('覆盖默认发音人 ShortName'),
  rate: prosodyValueSchema.optional().describe('覆盖默认语速，如 "+20%"、"-15%" 或倍率 1.2'),
  pitch: prosodyValueSchema.optional().describe('覆盖默认语调，如 "+10Hz"、"-20Hz" 或数字 10'),
  volume: prosodyValueSchema.optional().describe('覆盖默认音量，如 "+0%"、"+20%"、"-30%"'),
  outputPath: z.string().optional().describe('该条音频单独保存路径（可选）'),
  subtitlePath: z.string().optional().describe('该条字幕单独保存路径（可选）')
})

const batchItemResultSchema = z.object({
  id: z.string(),
  ok: z.boolean(),
  voice: z.string(),
  rate: z.string(),
  pitch: z.string(),
  volume: z.string(),
  bytes: z.number(),
  durationMs: z.number(),
  audioPath: z.string().nullable(),
  audioBase64: z.string().optional(),
  subtitlePath: z.string().nullable().optional(),
  srt: z.string().optional(),
  vtt: z.string().optional(),
  cueCount: z.number(),
  error: z.string().optional()
})

const srtCueResultSchema = z.object({
  index: z.number(),
  originalStart: z.string(),
  originalEnd: z.string(),
  originalDurationMs: z.number(),
  synthesizedDurationMs: z.number(),
  speaker: z.string().optional(),
  voice: z.string(),
  text: z.string(),
  bytes: z.number(),
  audioPath: z.string().nullable().optional(),
  ok: z.boolean(),
  error: z.string().optional()
})

export const ttsToolsSchema = {
  tts_voices: {
    name: 'tts_voices',
    operation: 'read' as const,
    description:
      '获取微软 Edge TTS 完整神经发音人清单（300+ 音色），支持按语言/地区、性别、场景分类、音色风格、多语种与关键字过滤及分页',
    shape: {
      locale: z.string().optional().describe('按语言或地区过滤（如 "zh"、"zh-CN"、"en-US"、"ja"）'),
      gender: z.enum(['Female', 'Male']).optional().describe('按性别过滤：Female 或 Male'),
      category: z.string().optional().describe('按内容场景过滤（如 "News"、"Novel"、"General"、"Conversation"）'),
      personality: z.string().optional().describe('按音色风格过滤（如 "Warm"、"Cheerful"、"Friendly"、"Lively"）'),
      multilingual: z.boolean().optional().describe('是否仅筛选多语种发音人（*Multilingual*）'),
      query: z.string().optional().describe('按名称/地区/风格关键字模糊搜索'),
      limit: z.number().int().min(1).max(500).optional().describe('单次返回条数上限（默认 50，最大 500）'),
      offset: z.number().int().min(0).optional().describe('分页起始偏移（默认 0）'),
      refresh: z.boolean().optional().describe('设为 true 跳过本地 24h 缓存，强制重新拉取完整列表')
    },
    outputShape: {
      total: z.number(),
      matched: z.number(),
      count: z.number(),
      offset: z.number(),
      cached: z.boolean(),
      locales: z.record(z.number()),
      voices: z.array(voiceInfoSchema)
    }
  },

  tts_speak: {
    name: 'tts_speak',
    operation: 'read' as const,
    description:
      '将单段文本合成为 Edge TTS 神经语音音频，支持语速、语调、音量与输出格式调节，并自动生成同步 SRT / VTT 字幕内容与文件',
    shape: {
      text: z.string().min(1).describe('待合成文本（最长 50,000 字符，超长自动智能分片并校正字幕偏移）'),
      voice: z.string().optional().describe('发音人 ShortName（默认 zh-CN-XiaoxiaoNeural，可用 tts_voices 查询）'),
      rate: prosodyValueSchema.optional().describe('语速：如 "+20%"、"-15%"、"+0%" 或倍率数字 1.2'),
      pitch: prosodyValueSchema.optional().describe('语调：如 "+10Hz"、"-20Hz"、"+0Hz" 或数字 10'),
      volume: prosodyValueSchema.optional().describe('音量：如 "+0%"、"+20%"、"-30%" 或数字'),
      outputFormat: outputFormatSchema.optional().describe('音频格式（默认 audio-24khz-48kbitrate-mono-mp3）'),
      outputPath: z.string().optional().describe('保存音频的文件路径（相对工作区或绝对路径；留空默认写入临时文件）'),
      includeSubtitles: z.boolean().optional().describe('是否在结果中返回同步 SRT/VTT 字幕文本（默认 true）'),
      subtitleFormat: subtitleFormatSchema.optional().describe('字幕格式：srt（默认）或 vtt'),
      subtitleBoundary: boundaryTypeSchema
        .optional()
        .describe('字幕切分粒度：SentenceBoundary（按句，默认）或 WordBoundary（按词）'),
      wordsPerCue: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe('WordBoundary 模式下每条字幕合并词数（默认 10）'),
      subtitlePath: z.string().optional().describe('保存字幕文件（.srt / .vtt）的路径（可选）'),
      includeCues: z.boolean().optional().describe('是否附带结构化 cues 时间轴数组（默认 false）'),
      returnBase64: z.boolean().optional().describe('是否返回音频 base64（默认 false，避免占用上下文）')
    },
    outputShape: {
      ok: z.boolean(),
      voice: z.string(),
      rate: z.string(),
      pitch: z.string(),
      volume: z.string(),
      outputFormat: outputFormatSchema,
      mimeType: z.string(),
      bytes: z.number(),
      durationMs: z.number(),
      audioPath: z.string().nullable(),
      audioBase64: z.string().optional(),
      subtitlePath: z.string().nullable().optional(),
      subtitleFormat: subtitleFormatSchema.optional(),
      srt: z.string().optional(),
      vtt: z.string().optional(),
      cueCount: z.number(),
      cues: z.array(subtitleCueSchema).optional(),
      error: z.string().optional()
    }
  },

  tts_batch: {
    name: 'tts_batch',
    operation: 'read' as const,
    description:
      '批量生成多条语音音频（1–50 条），每条可独立指定发音人、语速、语调与音量，支持输出目录、并发控制以及自动拼接合并音频与总 SRT 字幕',
    shape: {
      items: z.array(batchItemInputSchema).min(1).max(50).describe('待批量合成条目列表（1–50 条）'),
      voice: z.string().optional().describe('全局默认发音人 ShortName'),
      rate: prosodyValueSchema.optional().describe('全局默认语速'),
      pitch: prosodyValueSchema.optional().describe('全局默认语调'),
      volume: prosodyValueSchema.optional().describe('全局默认音量'),
      outputFormat: outputFormatSchema.optional().describe('音频格式（默认 audio-24khz-48kbitrate-mono-mp3）'),
      outputDir: z.string().optional().describe('统一输出目录（每条按序号与 id 命名保存）'),
      includeSubtitles: z.boolean().optional().describe('是否为每条返回字幕文本（默认 true）'),
      subtitleFormat: subtitleFormatSchema.optional().describe('字幕格式：srt（默认）或 vtt'),
      subtitleBoundary: boundaryTypeSchema.optional().describe('字幕切分粒度：SentenceBoundary（默认）或 WordBoundary'),
      wordsPerCue: z.number().int().min(1).max(50).optional().describe('WordBoundary 模式下每条字幕词数（默认 10）'),
      writeSubtitles: z.boolean().optional().describe('是否在音频同目录同时写入 .srt / .vtt 文件'),
      mergeAudio: z.boolean().optional().describe('是否将全部成功条目按顺序合并为一条完整音频并生成合并字幕'),
      mergedOutputPath: z.string().optional().describe('合并后音频的保存路径（mergeAudio=true 时有效）'),
      mergedSubtitlePath: z.string().optional().describe('合并后字幕的保存路径（mergeAudio=true 时有效）'),
      concurrency: z.number().int().min(1).max(5).optional().describe('最大并发合成数（默认 3，范围 1–5）'),
      returnBase64: z.boolean().optional().describe('是否为每条返回 base64（默认 false）')
    },
    outputShape: {
      ok: z.boolean(),
      total: z.number(),
      succeeded: z.number(),
      failed: z.number(),
      outputFormat: outputFormatSchema,
      outputDir: z.string().optional(),
      mergedAudioPath: z.string().nullable().optional(),
      mergedSubtitlePath: z.string().nullable().optional(),
      mergedSrt: z.string().optional(),
      mergedVtt: z.string().optional(),
      totalDurationMs: z.number(),
      items: z.array(batchItemResultSchema)
    }
  },

  tts_from_srt: {
    name: 'tts_from_srt',
    operation: 'read' as const,
    description:
      '直接解析 SRT / VTT 字幕文本或本地 .srt 文件并生成配音音频，支持多角色 [Speaker] 发音人映射、合并配音输出重对齐 SRT 或按字幕条拆分独立音频',
    shape: {
      srtContent: z.string().optional().describe('SRT / VTT 字幕文本内容（与 srtPath 二选一）'),
      srtPath: z.string().optional().describe('本地 .srt / .vtt 字幕文件路径（与 srtContent 二选一）'),
      mode: z
        .enum(['merged', 'per_cue'])
        .optional()
        .describe('输出模式：merged（合并成一条音频并输出重对齐 SRT，默认）或 per_cue（按字幕条拆分独立音频）'),
      voice: z.string().optional().describe('默认发音人 ShortName（默认 zh-CN-XiaoxiaoNeural）'),
      voiceMap: z
        .record(z.string())
        .optional()
        .describe('角色到发音人的映射表，配合字幕行前缀 [角色名] 自动切换音色，如 {"旁白": "zh-CN-YunxiNeural"}'),
      rate: prosodyValueSchema.optional().describe('全局语速'),
      pitch: prosodyValueSchema.optional().describe('全局语调'),
      volume: prosodyValueSchema.optional().describe('全局音量'),
      outputFormat: outputFormatSchema.optional().describe('音频格式（默认 audio-24khz-48kbitrate-mono-mp3）'),
      outputPath: z.string().optional().describe('merged 模式下的音频保存路径'),
      outputDir: z.string().optional().describe('per_cue 模式下的输出目录'),
      subtitlePath: z.string().optional().describe('merged 模式下重对齐 SRT 的保存路径'),
      concurrency: z.number().int().min(1).max(5).optional().describe('并发合成数（默认 3，范围 1–5）'),
      returnBase64: z.boolean().optional().describe('merged 模式下是否返回音频 base64（默认 false）')
    },
    outputShape: {
      ok: z.boolean(),
      mode: z.enum(['merged', 'per_cue']),
      cueCount: z.number(),
      succeeded: z.number(),
      failed: z.number(),
      outputFormat: outputFormatSchema,
      totalDurationMs: z.number(),
      audioPath: z.string().nullable().optional(),
      audioBase64: z.string().optional(),
      outputDir: z.string().optional(),
      subtitlePath: z.string().nullable().optional(),
      realignedSrt: z.string().optional(),
      cues: z.array(srtCueResultSchema)
    }
  },

  tts_status: {
    name: 'tts_status',
    operation: 'read' as const,
    description: '查询 Edge TTS 引擎状态、支持的输出音频格式、语速语调格式说明、发音人缓存状态与时钟偏移',
    shape: {},
    outputShape: {
      provider: z.literal('edge-tts'),
      requiresApiKey: z.boolean(),
      defaultVoice: z.string(),
      defaultOutputFormat: outputFormatSchema,
      supportedFormats: z.array(outputFormatSchema),
      prosodyFormats: z.object({
        rate: z.string(),
        pitch: z.string(),
        volume: z.string()
      }),
      voiceCache: z.object({
        enabled: z.boolean(),
        file: z.string().nullable(),
        entries: z.number(),
        updatedAt: z.string().nullable()
      }),
      clockSkewSeconds: z.number()
    }
  }
} as const

export const ttsToolMap = {
  tts_voices: { schema: ttsToolsSchema.tts_voices, handler: ttsVoices },
  tts_speak: { schema: ttsToolsSchema.tts_speak, handler: ttsSpeak },
  tts_batch: { schema: ttsToolsSchema.tts_batch, handler: ttsBatch },
  tts_from_srt: { schema: ttsToolsSchema.tts_from_srt, handler: ttsFromSrt },
  tts_status: { schema: ttsToolsSchema.tts_status, handler: ttsStatus }
} satisfies Record<
  string,
  {
    schema: {
      name: string
      operation: 'read' | 'write' | 'delete' | 'execute'
      description: string
      shape: Record<string, z.ZodTypeAny>
      outputShape: Record<string, z.ZodTypeAny>
    }
    handler: (input: any, ctx: TtsContext) => Promise<unknown>
  }
>
