import type { LocaleCode, LocalePreference } from '@/types'

export interface LocaleOption {
  code: LocaleCode
  flag: string
  label: string
}

export const LOCALES: readonly LocaleOption[] = [
  { code: 'zh-CN', flag: '🇨🇳', label: '简体中文' },
  { code: 'en', flag: '🇺🇸', label: 'English' },
  { code: 'ko', flag: '🇰🇷', label: '한국어' },
  { code: 'ja', flag: '🇯🇵', label: '日本語' },
  { code: 'fr', flag: '🇫🇷', label: 'Français' },
  { code: 'ru', flag: '🇷🇺', label: 'Русский' },
  { code: 'de', flag: '🇩🇪', label: 'Deutsch' },
  { code: 'id', flag: '🇮🇩', label: 'Bahasa Indonesia' },
  { code: 'tl', flag: '🇵🇭', label: 'Tagalog' },
  { code: 'sq', flag: '🇦🇱', label: 'Shqip' },
  { code: 'tr', flag: '🇹🇷', label: 'Türkçe' },
  { code: 'my', flag: '🇲🇲', label: 'မြန်မာ' },
  { code: 'th', flag: '🇹🇭', label: 'ไทย' },
  { code: 'vi', flag: '🇻🇳', label: 'Tiếng Việt' },
  { code: 'pl', flag: '🇵🇱', label: 'Polski' },
  { code: 'pt', flag: '🇵🇹', label: 'Português' }
] as const

const LOCALE_CODE_SET = new Set<string>(LOCALES.map((item) => item.code))

const PREFIX_MAP: Record<string, LocaleCode> = {
  zh: 'zh-CN',
  en: 'en',
  ko: 'ko',
  ja: 'ja',
  fr: 'fr',
  ru: 'ru',
  de: 'de',
  id: 'id',
  in: 'id',
  tl: 'tl',
  fil: 'tl',
  sq: 'sq',
  tr: 'tr',
  my: 'my',
  th: 'th',
  vi: 'vi',
  pl: 'pl',
  pt: 'pt'
}

export function isSupportedLocale(value: unknown): value is LocaleCode {
  return typeof value === 'string' && LOCALE_CODE_SET.has(value)
}

export function isValidLocalePreference(value: unknown): value is LocalePreference {
  return value === 'auto' || isSupportedLocale(value)
}

export function localeOptionOf(code: LocaleCode): LocaleOption {
  return LOCALES.find((item) => item.code === code) ?? LOCALES[1]!
}

/**
 * 按浏览器/系统语言列表自动匹配受支持的语言；未匹配到时回退为 English。
 */
export function detectBrowserLocale(candidates?: readonly string[]): LocaleCode {
  const list =
    candidates ??
    (typeof navigator !== 'undefined'
      ? navigator.languages && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : []
      : [])

  for (const raw of list) {
    if (!raw) continue
    const normalized = raw.trim().replace(/_/g, '-')
    const exact = LOCALES.find((item) => item.code.toLowerCase() === normalized.toLowerCase())
    if (exact) return exact.code
    const base = normalized.split('-')[0]?.toLowerCase()
    if (base && PREFIX_MAP[base]) return PREFIX_MAP[base]
  }
  return 'en'
}
