import type { TranslateLanguageInfo } from './types.js'

export const SUPPORTED_LANGUAGES: readonly TranslateLanguageInfo[] = [
  {
    code: 'zh-CN',
    name: 'Chinese (Simplified)',
    nativeName: '简体中文',
    googleCode: 'zh-CN',
    edgeCode: 'zh-Hans',
    aliases: ['zh', 'zh-cn', 'zh-hans', 'zh-sg']
  },
  {
    code: 'zh-TW',
    name: 'Chinese (Traditional)',
    nativeName: '繁體中文',
    googleCode: 'zh-TW',
    edgeCode: 'zh-Hant',
    aliases: ['zh-tw', 'zh-hant', 'zh-hk', 'zh-mo']
  },
  {
    code: 'en',
    name: 'English',
    nativeName: 'English',
    googleCode: 'en',
    edgeCode: 'en',
    aliases: ['en', 'en-us', 'en-gb']
  },
  {
    code: 'ja',
    name: 'Japanese',
    nativeName: '日本語',
    googleCode: 'ja',
    edgeCode: 'ja',
    aliases: ['ja', 'ja-jp']
  },
  {
    code: 'ko',
    name: 'Korean',
    nativeName: '한국어',
    googleCode: 'ko',
    edgeCode: 'ko',
    aliases: ['ko', 'ko-kr']
  },
  {
    code: 'fr',
    name: 'French',
    nativeName: 'Français',
    googleCode: 'fr',
    edgeCode: 'fr',
    aliases: ['fr', 'fr-fr', 'fr-ca']
  },
  {
    code: 'de',
    name: 'German',
    nativeName: 'Deutsch',
    googleCode: 'de',
    edgeCode: 'de',
    aliases: ['de', 'de-de']
  },
  {
    code: 'es',
    name: 'Spanish',
    nativeName: 'Español',
    googleCode: 'es',
    edgeCode: 'es',
    aliases: ['es', 'es-es', 'es-mx']
  },
  {
    code: 'pt',
    name: 'Portuguese',
    nativeName: 'Português',
    googleCode: 'pt',
    edgeCode: 'pt',
    aliases: ['pt', 'pt-br', 'pt-pt']
  },
  {
    code: 'ru',
    name: 'Russian',
    nativeName: 'Русский',
    googleCode: 'ru',
    edgeCode: 'ru',
    aliases: ['ru', 'ru-ru']
  },
  {
    code: 'it',
    name: 'Italian',
    nativeName: 'Italiano',
    googleCode: 'it',
    edgeCode: 'it',
    aliases: ['it', 'it-it']
  },
  {
    code: 'ar',
    name: 'Arabic',
    nativeName: 'العربية',
    googleCode: 'ar',
    edgeCode: 'ar',
    aliases: ['ar', 'ar-sa']
  },
  {
    code: 'hi',
    name: 'Hindi',
    nativeName: 'हिन्दी',
    googleCode: 'hi',
    edgeCode: 'hi',
    aliases: ['hi', 'hi-in']
  },
  {
    code: 'th',
    name: 'Thai',
    nativeName: 'ไทย',
    googleCode: 'th',
    edgeCode: 'th',
    aliases: ['th', 'th-th']
  },
  {
    code: 'vi',
    name: 'Vietnamese',
    nativeName: 'Tiếng Việt',
    googleCode: 'vi',
    edgeCode: 'vi',
    aliases: ['vi', 'vi-vn']
  },
  {
    code: 'id',
    name: 'Indonesian',
    nativeName: 'Bahasa Indonesia',
    googleCode: 'id',
    edgeCode: 'id',
    aliases: ['id', 'id-id']
  },
  {
    code: 'ms',
    name: 'Malay',
    nativeName: 'Bahasa Melayu',
    googleCode: 'ms',
    edgeCode: 'ms',
    aliases: ['ms', 'ms-my']
  },
  {
    code: 'tl',
    name: 'Filipino (Tagalog)',
    nativeName: 'Filipino',
    googleCode: 'tl',
    edgeCode: 'fil',
    aliases: ['tl', 'fil', 'tl-ph', 'fil-ph']
  },
  {
    code: 'tr',
    name: 'Turkish',
    nativeName: 'Türkçe',
    googleCode: 'tr',
    edgeCode: 'tr',
    aliases: ['tr', 'tr-tr']
  },
  {
    code: 'pl',
    name: 'Polish',
    nativeName: 'Polski',
    googleCode: 'pl',
    edgeCode: 'pl',
    aliases: ['pl', 'pl-pl']
  },
  {
    code: 'nl',
    name: 'Dutch',
    nativeName: 'Nederlands',
    googleCode: 'nl',
    edgeCode: 'nl',
    aliases: ['nl', 'nl-nl']
  },
  {
    code: 'uk',
    name: 'Ukrainian',
    nativeName: 'Українська',
    googleCode: 'uk',
    edgeCode: 'uk',
    aliases: ['uk', 'uk-ua']
  },
  {
    code: 'sv',
    name: 'Swedish',
    nativeName: 'Svenska',
    googleCode: 'sv',
    edgeCode: 'sv',
    aliases: ['sv', 'sv-se']
  },
  {
    code: 'el',
    name: 'Greek',
    nativeName: 'Ελληνικά',
    googleCode: 'el',
    edgeCode: 'el',
    aliases: ['el', 'el-gr']
  },
  {
    code: 'he',
    name: 'Hebrew',
    nativeName: 'עברית',
    googleCode: 'iw',
    edgeCode: 'he',
    aliases: ['he', 'iw', 'he-il']
  },
  {
    code: 'sq',
    name: 'Albanian',
    nativeName: 'Shqip',
    googleCode: 'sq',
    edgeCode: 'sq',
    aliases: ['sq', 'sq-al']
  },
  {
    code: 'my',
    name: 'Burmese',
    nativeName: 'မြန်မာ',
    googleCode: 'my',
    edgeCode: 'my',
    aliases: ['my', 'my-mm']
  }
]

const ALIAS_TO_LANG = new Map<string, TranslateLanguageInfo>()
for (const info of SUPPORTED_LANGUAGES) {
  ALIAS_TO_LANG.set(info.code.toLowerCase(), info)
  ALIAS_TO_LANG.set(info.googleCode.toLowerCase(), info)
  ALIAS_TO_LANG.set(info.edgeCode.toLowerCase(), info)
  for (const alias of info.aliases) {
    ALIAS_TO_LANG.set(alias.toLowerCase(), info)
  }
}

export function findLanguageInfo(raw: string): TranslateLanguageInfo | undefined {
  const cleaned = raw.trim().replace(/_/g, '-')
  if (!cleaned) return undefined
  const lower = cleaned.toLowerCase()
  const exact = ALIAS_TO_LANG.get(lower)
  if (exact) return exact
  const base = lower.split('-')[0] ?? ''
  return ALIAS_TO_LANG.get(base)
}

export function normalizeTargetLang(raw: string): string {
  const cleaned = raw.trim().replace(/_/g, '-')
  if (!cleaned) return 'en'
  const matched = findLanguageInfo(cleaned)
  return matched ? matched.code : cleaned
}

export function normalizeSourceLang(raw?: string): string {
  const cleaned = (raw ?? '').trim().replace(/_/g, '-')
  if (!cleaned || cleaned.toLowerCase() === 'auto') return 'auto'
  const matched = findLanguageInfo(cleaned)
  return matched ? matched.code : cleaned
}

export function toGoogleLang(normalized: string): string {
  if (normalized === 'auto') return 'auto'
  return findLanguageInfo(normalized)?.googleCode ?? normalized
}

export function toEdgeLang(normalized: string): string {
  if (normalized === 'auto') return ''
  return findLanguageInfo(normalized)?.edgeCode ?? normalized
}

export function listSupportedLanguages(query?: string): TranslateLanguageInfo[] {
  const needle = query?.trim().toLowerCase()
  if (!needle) return [...SUPPORTED_LANGUAGES]
  return SUPPORTED_LANGUAGES.filter(
    (lang) =>
      lang.code.toLowerCase().includes(needle) ||
      lang.name.toLowerCase().includes(needle) ||
      lang.nativeName.toLowerCase().includes(needle) ||
      lang.aliases.some((a) => a.toLowerCase().includes(needle))
  )
}
