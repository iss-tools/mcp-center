export interface TranslateFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: AbortSignal
}

export interface TranslateFetchResponse {
  status: number
  headers: {
    get(name: string): string | null
  }
  text(): Promise<string>
}

export type TranslateFetchLike = (url: string, init?: TranslateFetchInit) => Promise<TranslateFetchResponse>

export type TranslateProvider = 'google' | 'edge' | 'cache' | 'none'

export type TranslateEngineChoice = 'auto' | 'google' | 'edge'

export interface TranslateCallOptions {
  sourceLang?: string
  provider?: TranslateEngineChoice
  bypassCache?: boolean
}

export interface TranslateLanguageInfo {
  code: string
  name: string
  nativeName: string
  googleCode: string
  edgeCode: string
  aliases: string[]
}

export interface TranslateTextResult {
  ok: boolean
  text: string
  translation: string
  sourceLang: string
  detectedLang?: string
  targetLang: string
  provider: TranslateProvider
  cached: boolean
  error?: string
}

export interface TranslateBatchResult {
  ok: boolean
  sourceLang: string
  targetLang: string
  translations: string[]
  provider: TranslateProvider
  cached: number
  translated: number
  error?: string
}

export interface TranslateDetectResult {
  ok: boolean
  language: string
  languageName?: string
  confidence?: number
  provider: 'google' | 'edge' | 'none'
  error?: string
}

export interface TranslateLanguagesResult {
  count: number
  languages: TranslateLanguageInfo[]
}

export interface TranslateProviderInfo {
  id: 'google' | 'edge'
  name: string
  requiresApiKey: boolean
  supportsSourceLang: boolean
  supportsDetect: boolean
  supportsBatch: boolean
  cooldownRemainingMs: number
}

export interface TranslateProvidersResult {
  providers: TranslateProviderInfo[]
  cache: {
    enabled: boolean
    file: string | null
    entries: number
  }
}

export interface TranslatorOptions {
  cacheFile?: string | null
  fetchImpl?: TranslateFetchLike
  timeoutMs?: number
  now?: () => number
}

export interface Translator {
  translate(targetLang: string, texts: readonly string[], options?: TranslateCallOptions): Promise<TranslateBatchResult>
  translateText(text: string, targetLang: string, options?: TranslateCallOptions): Promise<TranslateTextResult>
  detectLanguage(text: string, options?: { provider?: TranslateEngineChoice }): Promise<TranslateDetectResult>
  status(): Promise<TranslateProvidersResult>
}

export interface TranslateContext {
  translator?: Translator
  fetchImpl?: TranslateFetchLike
  cacheFile?: string | null
  timeoutMs?: number
}
