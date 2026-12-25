import { createTranslator, getSharedTranslator } from './engine.js'
import { listSupportedLanguages } from './languages.js'
import type {
  TranslateBatchResult,
  TranslateContext,
  TranslateDetectResult,
  TranslateEngineChoice,
  TranslateLanguagesResult,
  TranslateProvidersResult,
  TranslateTextResult,
  Translator
} from './types.js'

const MAX_BATCH_ITEMS = 200
const MAX_TEXT_LEN = 10_000

function resolveTranslator(ctx: TranslateContext): Translator {
  if (ctx.translator) return ctx.translator
  if (ctx.fetchImpl || ctx.cacheFile !== undefined || ctx.timeoutMs !== undefined) {
    return createTranslator({
      fetchImpl: ctx.fetchImpl,
      cacheFile: ctx.cacheFile,
      timeoutMs: ctx.timeoutMs
    })
  }
  return getSharedTranslator()
}

export async function translateText(
  input: {
    text: string
    targetLang: string
    sourceLang?: string
    provider?: TranslateEngineChoice
    bypassCache?: boolean
  },
  ctx: TranslateContext = {}
): Promise<TranslateTextResult> {
  const text = input.text.slice(0, MAX_TEXT_LEN)
  return resolveTranslator(ctx).translateText(text, input.targetLang, {
    sourceLang: input.sourceLang,
    provider: input.provider,
    bypassCache: input.bypassCache
  })
}

export async function translateBatch(
  input: {
    texts: string[]
    targetLang: string
    sourceLang?: string
    provider?: TranslateEngineChoice
    bypassCache?: boolean
  },
  ctx: TranslateContext = {}
): Promise<TranslateBatchResult> {
  if (input.texts.length > MAX_BATCH_ITEMS) {
    throw new Error(`单次最多翻译 ${MAX_BATCH_ITEMS} 条文本`)
  }
  const texts = input.texts.map((item) => item.slice(0, MAX_TEXT_LEN))
  return resolveTranslator(ctx).translate(input.targetLang, texts, {
    sourceLang: input.sourceLang,
    provider: input.provider,
    bypassCache: input.bypassCache
  })
}

export async function translateDetect(
  input: { text: string; provider?: TranslateEngineChoice },
  ctx: TranslateContext = {}
): Promise<TranslateDetectResult> {
  return resolveTranslator(ctx).detectLanguage(input.text, { provider: input.provider })
}

export async function translateLanguages(
  input: { query?: string } = {},
  _ctx: TranslateContext = {}
): Promise<TranslateLanguagesResult> {
  const languages = listSupportedLanguages(input.query)
  return { count: languages.length, languages }
}

export async function translateProviders(
  _input: Record<string, never> = {},
  ctx: TranslateContext = {}
): Promise<TranslateProvidersResult> {
  return resolveTranslator(ctx).status()
}
