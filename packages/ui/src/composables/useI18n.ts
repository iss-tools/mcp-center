import { computed, ref, watchEffect } from 'vue'
import { LOCALES, detectBrowserLocale, isValidLocalePreference, localeOptionOf } from '@/i18n/locales'
import { LOADED_MESSAGES, en, loadLocaleMessages, type MessageKey } from '@/i18n/messages'
import { isPromiseLike, type LocaleStorageAdapter } from '@/lib/storage'
import type { LocaleCode, LocalePreference } from '@/types'

export type { LocaleStorageAdapter } from '@/lib/storage'

const DEFAULT_STORAGE_KEY = 'mcp-center:locale'

export type LocaleMessageOverrides = Partial<Record<LocaleCode, Partial<Record<MessageKey, string>>>>

export interface I18nConfigOptions {
  /** 是否同步修改 document.documentElement.lang（默认 false） */
  syncDocumentLang?: boolean
  /** 是否持久化语言偏好（默认 false） */
  persist?: boolean
  /** 自定义 localStorage 键名（默认 mcp-center:locale） */
  storageKey?: string
  /** 自定义读写存储适配器（支持同步或异步，覆盖默认 localStorage） */
  storage?: LocaleStorageAdapter
  /** 覆盖或定制内置翻译词条 */
  messages?: LocaleMessageOverrides
}

let activeStorageKey = DEFAULT_STORAGE_KEY
let activeStorage: LocaleStorageAdapter | null = null
let loadVersion = 0

function readStoredLocaleSync(): LocalePreference {
  try {
    if (activeStorage) {
      const raw = activeStorage.get()
      if (!isPromiseLike(raw) && isValidLocalePreference(raw)) return raw
      return 'auto'
    }
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(activeStorageKey) : null
    if (isValidLocalePreference(raw)) return raw
  } catch {
    // ignore storage errors
  }
  return 'auto'
}

function hydrateStoredLocale(): void {
  const version = ++loadVersion
  try {
    if (activeStorage) {
      const raw = activeStorage.get()
      if (isPromiseLike(raw)) {
        void Promise.resolve(raw)
          .then((resolved) => {
            if (version !== loadVersion) return
            if (isValidLocalePreference(resolved) && resolved !== 'auto') {
              preference.value = resolved
            }
          })
          .catch(() => undefined)
        return
      }
      if (isValidLocalePreference(raw) && raw !== 'auto') {
        preference.value = raw
      }
      return
    }
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(activeStorageKey) : null
    if (isValidLocalePreference(raw) && raw !== 'auto') {
      preference.value = raw
    }
  } catch {
    // ignore storage errors
  }
}

function writeStoredLocale(value: LocalePreference): void {
  try {
    if (activeStorage) {
      void Promise.resolve(activeStorage.set(value)).catch(() => undefined)
    } else if (typeof window !== 'undefined') {
      window.localStorage.setItem(activeStorageKey, value)
    }
  } catch {
    // ignore storage errors
  }
}

const preference = ref<LocalePreference>(readStoredLocaleSync())
const detected = ref<LocaleCode>(detectBrowserLocale())
const syncDocumentLang = ref(false)
const persistLocale = ref(false)
const customMessages = ref<LocaleMessageOverrides>({})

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

  if (syncDocumentLang.value && typeof document !== 'undefined') {
    document.documentElement.lang = activeLocale
  }
  if (persistLocale.value) {
    writeStoredLocale(preference.value)
  }
})

export function setLocaleMessages(overrides?: LocaleMessageOverrides): void {
  customMessages.value = overrides ? { ...overrides } : {}
}

export function configureI18n(options: I18nConfigOptions): void {
  let storageChanged = false
  if (typeof options.storageKey === 'string' && options.storageKey.trim()) {
    activeStorageKey = options.storageKey.trim()
    storageChanged = true
  }
  if (options.storage !== undefined) {
    activeStorage = options.storage
    storageChanged = true
  }
  if (storageChanged) {
    hydrateStoredLocale()
  }
  if (options.messages !== undefined) {
    setLocaleMessages(options.messages)
  }
  if (typeof options.syncDocumentLang === 'boolean') syncDocumentLang.value = options.syncDocumentLang
  if (typeof options.persist === 'boolean') persistLocale.value = options.persist
}

function setLocale(next: LocalePreference): void {
  if (isValidLocalePreference(next)) {
    loadVersion += 1
    preference.value = next
  }
}

function syncFromConfig(next?: LocalePreference): void {
  if (isValidLocalePreference(next)) {
    loadVersion += 1
    preference.value = next
  }
}

function t(key: MessageKey, params?: Record<string, string | number>): string {
  const override = customMessages.value[locale.value]?.[key]
  const dict = LOADED_MESSAGES[locale.value]
  let template = override ?? dict?.[key] ?? en[key] ?? key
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
    setMessages: setLocaleMessages,
    syncFromConfig,
    ensureLocaleLoaded,
    configureI18n,
    t
  }
}
