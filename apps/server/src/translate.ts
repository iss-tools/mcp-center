import path from 'node:path'
import { centerHome } from '@iss-ai/mcp-center-shared/node'
import {
  createTranslator as createCoreTranslator,
  normalizeTargetLang,
  type TranslateFetchLike,
  type Translator,
  type TranslatorOptions
} from '@iss-ai/mcp-center-mcp-translate'
import { proxyFetch } from './proxied-fetch.js'

export type FetchLike = TranslateFetchLike
export type { Translator, TranslatorOptions }
export { normalizeTargetLang }

export function createTranslator(options: TranslatorOptions = {}): Translator {
  return createCoreTranslator({
    cacheFile:
      options.cacheFile === undefined ? path.join(centerHome(), 'cache', 'translations.json') : options.cacheFile,
    fetchImpl: options.fetchImpl ?? proxyFetch,
    timeoutMs: options.timeoutMs,
    now: options.now
  })
}

let sharedTranslator: Translator | null = null

export function getSharedTranslator(): Translator {
  if (!sharedTranslator) {
    sharedTranslator = createTranslator()
  }
  return sharedTranslator
}
