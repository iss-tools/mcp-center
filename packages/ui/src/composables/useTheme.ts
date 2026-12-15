import { computed, ref, watchEffect } from 'vue'
import { isPromiseLike, type ThemeStorageAdapter } from '@/lib/storage'
import type { ThemeMode } from '@/types'

export type { ThemeStorageAdapter } from '@/lib/storage'

const DEFAULT_STORAGE_KEY = 'mcp-center:theme'

export interface ThemeConfigOptions {
  /** 是否将 dark 类同步到 document.documentElement（默认 false） */
  syncDocument?: boolean
  /** 是否持久化主题模式（默认 false） */
  persist?: boolean
  /** 自定义 localStorage 键名（默认 mcp-center:theme） */
  storageKey?: string
  /** 自定义读写存储适配器（支持同步或异步，覆盖默认 localStorage） */
  storage?: ThemeStorageAdapter
}

let activeStorageKey = DEFAULT_STORAGE_KEY
let activeStorage: ThemeStorageAdapter | null = null
let loadVersion = 0

function isValidThemeMode(value: unknown): value is ThemeMode {
  return value === 'auto' || value === 'dark' || value === 'light'
}

function readStoredThemeSync(): ThemeMode {
  try {
    if (activeStorage) {
      const raw = activeStorage.get()
      if (!isPromiseLike(raw) && isValidThemeMode(raw)) return raw
      return 'auto'
    }
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(activeStorageKey) : null
    if (isValidThemeMode(raw)) return raw
  } catch {
    // ignore storage errors
  }
  return 'auto'
}

function hydrateStoredTheme(): void {
  const version = ++loadVersion
  try {
    if (activeStorage) {
      const raw = activeStorage.get()
      if (isPromiseLike(raw)) {
        void Promise.resolve(raw)
          .then((resolved) => {
            if (version !== loadVersion) return
            if (isValidThemeMode(resolved) && resolved !== 'auto') {
              preference.value = resolved
            }
          })
          .catch(() => undefined)
        return
      }
      if (isValidThemeMode(raw) && raw !== 'auto') {
        preference.value = raw
      }
      return
    }
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(activeStorageKey) : null
    if (isValidThemeMode(raw) && raw !== 'auto') {
      preference.value = raw
    }
  } catch {
    // ignore storage errors
  }
}

function writeStoredTheme(value: ThemeMode): void {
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

const mediaQuery =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null

const systemDark = ref<boolean>(mediaQuery?.matches ?? false)

if (mediaQuery) {
  const onChange = (event: MediaQueryListEvent): void => {
    systemDark.value = event.matches
  }
  if (typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', onChange)
  } else if (typeof mediaQuery.addListener === 'function') {
    mediaQuery.addListener(onChange)
  }
}

const preference = ref<ThemeMode>(readStoredThemeSync())
const syncDocument = ref(false)
const persistTheme = ref(false)

const resolved = computed<'light' | 'dark'>(() => {
  if (preference.value === 'auto') return systemDark.value ? 'dark' : 'light'
  return preference.value
})

const isDark = computed(() => resolved.value === 'dark')

watchEffect(() => {
  if (syncDocument.value && typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', resolved.value === 'dark')
  }
  if (persistTheme.value) {
    writeStoredTheme(preference.value)
  }
})

export function configureTheme(options: ThemeConfigOptions): void {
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
    hydrateStoredTheme()
  }
  if (typeof options.syncDocument === 'boolean') syncDocument.value = options.syncDocument
  if (typeof options.persist === 'boolean') persistTheme.value = options.persist
}

function setTheme(next: ThemeMode): void {
  loadVersion += 1
  preference.value = next
}

function syncFromConfig(next?: ThemeMode): void {
  if (isValidThemeMode(next)) {
    loadVersion += 1
    preference.value = next
  }
}

export function useTheme() {
  return {
    mode: preference,
    preference,
    resolved,
    isDark,
    setTheme,
    syncFromConfig,
    configureTheme
  }
}
