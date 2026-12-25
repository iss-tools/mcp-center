export type TtsGender = 'Female' | 'Male'

export type TtsBoundaryType = 'SentenceBoundary' | 'WordBoundary'

export type TtsSubtitleFormat = 'srt' | 'vtt'

export type TtsOutputFormat =
  | 'audio-24khz-48kbitrate-mono-mp3'
  | 'audio-24khz-96kbitrate-mono-mp3'
  | 'webm-24khz-16bit-mono-opus'
  | 'ogg-24khz-16bit-mono-opus'

export interface TtsFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: AbortSignal
}

export interface TtsFetchResponse {
  status: number
  headers: {
    get(name: string): string | null
  }
  text(): Promise<string>
}

export type TtsFetchLike = (url: string, init?: TtsFetchInit) => Promise<TtsFetchResponse>

export interface RawEdgeVoice {
  Name: string
  ShortName: string
  Gender: string
  Locale: string
  SuggestedCodec?: string
  FriendlyName?: string
  Status?: string
  VoiceTag?: {
    ContentCategories?: string[]
    VoicePersonalities?: string[]
  }
}

export interface EdgeVoiceInfo {
  shortName: string
  name: string
  friendlyName: string
  locale: string
  language: string
  gender: string
  contentCategories: string[]
  voicePersonalities: string[]
  status: string
  suggestedCodec: string
  multilingual: boolean
}

export interface TtsVoicesFilter {
  locale?: string
  gender?: TtsGender
  category?: string
  personality?: string
  multilingual?: boolean
  query?: string
  limit?: number
  offset?: number
  refresh?: boolean
}

export interface TtsVoicesResult {
  total: number
  matched: number
  count: number
  offset: number
  cached: boolean
  locales: Record<string, number>
  voices: EdgeVoiceInfo[]
}

export interface TtsBoundaryEvent {
  type: TtsBoundaryType
  offsetTicks: number
  durationTicks: number
  text: string
}

export interface TtsSubtitleCue {
  index: number
  startMs: number
  endMs: number
  startTime: string
  endTime: string
  text: string
}

export interface TtsSynthesisRaw {
  audio: Buffer
  durationMs: number
  boundaries: TtsBoundaryEvent[]
  outputFormat: TtsOutputFormat
  mimeType: string
}

export type TtsSynthesizeImpl = (params: {
  text: string
  voice: string
  rate: string
  pitch: string
  volume: string
  outputFormat: TtsOutputFormat
  boundary: TtsBoundaryType
  timeoutMs: number
}) => Promise<TtsSynthesisRaw>

export interface TtsSpeakInput {
  text: string
  voice?: string
  rate?: string | number
  pitch?: string | number
  volume?: string | number
  outputFormat?: TtsOutputFormat
  outputPath?: string
  includeSubtitles?: boolean
  subtitleFormat?: TtsSubtitleFormat
  subtitleBoundary?: TtsBoundaryType
  wordsPerCue?: number
  subtitlePath?: string
  includeCues?: boolean
  returnBase64?: boolean
}

export interface TtsSpeakResult {
  ok: boolean
  voice: string
  rate: string
  pitch: string
  volume: string
  outputFormat: TtsOutputFormat
  mimeType: string
  bytes: number
  durationMs: number
  audioPath: string | null
  audioBase64?: string
  subtitlePath?: string | null
  subtitleFormat?: TtsSubtitleFormat
  srt?: string
  vtt?: string
  cueCount: number
  cues?: TtsSubtitleCue[]
  error?: string
}

export interface TtsBatchItemInput {
  id?: string
  text: string
  voice?: string
  rate?: string | number
  pitch?: string | number
  volume?: string | number
  outputPath?: string
  subtitlePath?: string
}

export interface TtsBatchInput {
  items: TtsBatchItemInput[]
  voice?: string
  rate?: string | number
  pitch?: string | number
  volume?: string | number
  outputFormat?: TtsOutputFormat
  outputDir?: string
  includeSubtitles?: boolean
  subtitleFormat?: TtsSubtitleFormat
  subtitleBoundary?: TtsBoundaryType
  wordsPerCue?: number
  writeSubtitles?: boolean
  mergeAudio?: boolean
  mergedOutputPath?: string
  mergedSubtitlePath?: string
  concurrency?: number
  returnBase64?: boolean
}

export interface TtsBatchItemResult {
  id: string
  ok: boolean
  voice: string
  rate: string
  pitch: string
  volume: string
  bytes: number
  durationMs: number
  audioPath: string | null
  audioBase64?: string
  subtitlePath?: string | null
  srt?: string
  vtt?: string
  cueCount: number
  error?: string
}

export interface TtsBatchResult {
  ok: boolean
  total: number
  succeeded: number
  failed: number
  outputFormat: TtsOutputFormat
  outputDir?: string
  mergedAudioPath?: string | null
  mergedSubtitlePath?: string | null
  mergedSrt?: string
  mergedVtt?: string
  totalDurationMs: number
  items: TtsBatchItemResult[]
}

export interface TtsFromSrtInput {
  srtContent?: string
  srtPath?: string
  mode?: 'merged' | 'per_cue'
  voice?: string
  voiceMap?: Record<string, string>
  rate?: string | number
  pitch?: string | number
  volume?: string | number
  outputFormat?: TtsOutputFormat
  outputPath?: string
  outputDir?: string
  subtitlePath?: string
  concurrency?: number
  returnBase64?: boolean
}

export interface TtsSrtCueSynthesisResult {
  index: number
  originalStart: string
  originalEnd: string
  originalDurationMs: number
  synthesizedDurationMs: number
  speaker?: string
  voice: string
  text: string
  bytes: number
  audioPath?: string | null
  ok: boolean
  error?: string
}

export interface TtsFromSrtResult {
  ok: boolean
  mode: 'merged' | 'per_cue'
  cueCount: number
  succeeded: number
  failed: number
  outputFormat: TtsOutputFormat
  totalDurationMs: number
  audioPath?: string | null
  audioBase64?: string
  outputDir?: string
  subtitlePath?: string | null
  realignedSrt?: string
  cues: TtsSrtCueSynthesisResult[]
}

export interface TtsStatusResult {
  provider: 'edge-tts'
  requiresApiKey: boolean
  defaultVoice: string
  defaultOutputFormat: TtsOutputFormat
  supportedFormats: TtsOutputFormat[]
  prosodyFormats: {
    rate: string
    pitch: string
    volume: string
  }
  voiceCache: {
    enabled: boolean
    file: string | null
    entries: number
    updatedAt: string | null
  }
  clockSkewSeconds: number
}

export interface EdgeTtsOptions {
  fetchImpl?: TtsFetchLike
  synthesizeImpl?: TtsSynthesizeImpl
  voiceCacheFile?: string | null
  timeoutMs?: number
  now?: () => number
}

export interface EdgeTtsEngine {
  listVoices(filter?: TtsVoicesFilter): Promise<TtsVoicesResult>
  synthesize(params: {
    text: string
    voice?: string
    rate?: string | number
    pitch?: string | number
    volume?: string | number
    outputFormat?: TtsOutputFormat
    boundary?: TtsBoundaryType
    timeoutMs?: number
  }): Promise<TtsSynthesisRaw>
  status(): Promise<TtsStatusResult>
}

export interface TtsContext {
  workspace?: string
  engine?: EdgeTtsEngine
  fetchImpl?: TtsFetchLike
  synthesizeImpl?: TtsSynthesizeImpl
  voiceCacheFile?: string | null
  timeoutMs?: number
}
