import { z } from 'zod'
import { translateBatch, translateDetect, translateLanguages, translateProviders, translateText } from './actions.js'

const providerOutputSchema = z.enum(['google', 'edge', 'cache', 'none'])
const engineChoiceSchema = z.enum(['auto', 'google', 'edge'])

export const translateTextSchema = {
  name: 'translate_text',
  description: '将单段文本翻译为目标语言（免 Key，自动优先 Google 并在失败时降级 Edge，内置持久化缓存）',
  operation: 'read',
  shape: {
    text: z.string().min(1).max(10_000).describe('待翻译文本'),
    targetLang: z
      .string()
      .min(1)
      .max(16)
      .describe('目标语言代码（如 zh-CN、en、ja、ko，可用 translate_languages 查询）'),
    sourceLang: z.string().min(1).max(16).optional().describe('源语言代码，默认 auto 自动检测'),
    provider: engineChoiceSchema.optional().describe('翻译引擎：auto（默认自动降级）、google 或 edge'),
    bypassCache: z.boolean().optional().describe('是否跳过本地缓存强制重新翻译，默认 false')
  },
  outputShape: {
    ok: z.boolean(),
    text: z.string(),
    translation: z.string(),
    sourceLang: z.string(),
    detectedLang: z.string().optional(),
    targetLang: z.string(),
    provider: providerOutputSchema,
    cached: z.boolean(),
    error: z.string().optional()
  }
} as const

export const translateBatchSchema = {
  name: 'translate_batch',
  description: '批量翻译多段文本为目标语言（单次最多 200 条，自动去重、缓存与批量分片）',
  operation: 'read',
  shape: {
    texts: z.array(z.string().max(10_000)).min(1).max(200).describe('待翻译文本数组（1~200 条）'),
    targetLang: z.string().min(1).max(16).describe('目标语言代码（如 zh-CN、en、ja）'),
    sourceLang: z.string().min(1).max(16).optional().describe('源语言代码，默认 auto 自动检测'),
    provider: engineChoiceSchema.optional().describe('翻译引擎：auto（默认）、google 或 edge'),
    bypassCache: z.boolean().optional().describe('是否跳过本地缓存强制重新翻译，默认 false')
  },
  outputShape: {
    ok: z.boolean(),
    sourceLang: z.string(),
    targetLang: z.string(),
    translations: z.array(z.string()),
    provider: providerOutputSchema,
    cached: z.number().int(),
    translated: z.number().int(),
    error: z.string().optional()
  }
} as const

export const translateDetectSchema = {
  name: 'translate_detect',
  description: '自动检测输入文本的语种代码及语言名称',
  operation: 'read',
  shape: {
    text: z.string().min(1).max(4_000).describe('待检测语种的文本'),
    provider: engineChoiceSchema.optional().describe('检测引擎：auto（默认）、google 或 edge')
  },
  outputShape: {
    ok: z.boolean(),
    language: z.string(),
    languageName: z.string().optional(),
    confidence: z.number().optional(),
    provider: z.enum(['google', 'edge', 'none']),
    error: z.string().optional()
  }
} as const

export const translateLanguagesSchema = {
  name: 'translate_languages',
  description: '列出内置支持的常用语言代码、名称、本地名及 Google/Edge 映射关系，支持按关键词筛选',
  operation: 'read',
  shape: {
    query: z.string().optional().describe('可选筛选关键词（匹配语言代码、英文名、本地名或别名，如 zh、日、ja）')
  },
  outputShape: {
    count: z.number().int(),
    languages: z.array(
      z.object({
        code: z.string(),
        name: z.string(),
        nativeName: z.string(),
        googleCode: z.string(),
        edgeCode: z.string(),
        aliases: z.array(z.string())
      })
    )
  }
} as const

export const translateProvidersSchema = {
  name: 'translate_providers',
  description: '查看当前翻译引擎列表、能力、冷却状态与本地翻译缓存统计',
  operation: 'read',
  shape: {},
  outputShape: {
    providers: z.array(
      z.object({
        id: z.enum(['google', 'edge']),
        name: z.string(),
        requiresApiKey: z.boolean(),
        supportsSourceLang: z.boolean(),
        supportsDetect: z.boolean(),
        supportsBatch: z.boolean(),
        cooldownRemainingMs: z.number().int()
      })
    ),
    cache: z.object({
      enabled: z.boolean(),
      file: z.string().nullable(),
      entries: z.number().int()
    })
  }
} as const

export const translateToolsSchema = [
  translateTextSchema,
  translateBatchSchema,
  translateDetectSchema,
  translateLanguagesSchema,
  translateProvidersSchema
] as const

export const translateToolMap = {
  translate_text: { schema: translateTextSchema, handler: translateText },
  translate_batch: { schema: translateBatchSchema, handler: translateBatch },
  translate_detect: { schema: translateDetectSchema, handler: translateDetect },
  translate_languages: { schema: translateLanguagesSchema, handler: translateLanguages },
  translate_providers: { schema: translateProvidersSchema, handler: translateProviders }
} as const

export const toolsSchema = translateToolsSchema
export const toolMap = translateToolMap
