import { computed, ref, watchEffect } from 'vue'
import { LOCALES, detectBrowserLocale, isValidLocalePreference, localeOptionOf } from '@/i18n/locales'
import { LOADED_MESSAGES, en, loadLocaleMessages, type MessageKey } from '@/i18n/messages'
import type { LocaleCode, LocalePreference } from '@/types'

const STORAGE_KEY = 'mcp-center:locale'

function readStoredLocale(): LocalePreference {
  if (typeof window === 'undefined') return 'auto'
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (isValidLocalePreference(raw)) return raw
  } catch {
    // ignore storage errors
  }
  return 'auto'
}

const preference = ref<LocalePreference>(readStoredLocale())
const detected = ref<LocaleCode>(detectBrowserLocale())

const locale = computed<LocaleCode>(() => (preference.value === 'auto' ? detected.value : preference.value))
const currentOption = computed(() => localeOptionOf(locale.value))

async function ensureLocaleLoaded(target: LocaleCode = locale.value): Promise<boolean> {
  if (LOADED_MESSAGES[target]) return true
  try {
    await loadLocaleMessages(target)
    return true
  } catch {
    return false
  }
}

function retryActiveLocaleIfNeeded(): void {
  const activeLocale = locale.value
  if (!LOADED_MESSAGES[activeLocale]) {
    void ensureLocaleLoaded(activeLocale)
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', retryActiveLocaleIfNeeded)
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') retryActiveLocaleIfNeeded()
    })
  }
}

watchEffect(() => {
  const activeLocale = locale.value
  void ensureLocaleLoaded(activeLocale)

  if (typeof document !== 'undefined') {
    document.documentElement.lang = activeLocale
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, preference.value)
    } catch {
      // ignore
    }
  }
})

function setLocale(next: LocalePreference): void {
  if (isValidLocalePreference(next)) {
    preference.value = next
  }
}

function syncFromConfig(next?: LocalePreference): void {
  if (isValidLocalePreference(next)) {
    preference.value = next
  }
}

function t(key: MessageKey, params?: Record<string, string | number>): string {
  const dict = LOADED_MESSAGES[locale.value]
  let template = dict?.[key] ?? en[key] ?? key
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      template = template.replaceAll(`{${name}}`, String(value))
    }
  }
  return template
}

export function useI18n() {
  return {
    locales: LOCALES,
    preference,
    detected,
    locale,
    currentOption,
    setLocale,
    syncFromConfig,
    ensureLocaleLoaded,
    t
  }
}
