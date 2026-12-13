import { computed, ref, watchEffect } from 'vue'
import type { ThemeMode } from '@/types'

const STORAGE_KEY = 'mcp-center:theme'

function readStoredTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'auto'
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === 'auto' || raw === 'dark' || raw === 'light') return raw
  } catch {
    // ignore storage errors
  }
  return 'auto'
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

const preference = ref<ThemeMode>(readStoredTheme())

const resolved = computed<'light' | 'dark'>(() => {
  if (preference.value === 'auto') return systemDark.value ? 'dark' : 'light'
  return preference.value
})

const isDark = computed(() => resolved.value === 'dark')

watchEffect(() => {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.toggle('dark', resolved.value === 'dark')
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, preference.value)
    } catch {
      // ignore
    }
  }
})

function setTheme(next: ThemeMode): void {
  preference.value = next
}

function syncFromConfig(next?: ThemeMode): void {
  if (next === 'auto' || next === 'light' || next === 'dark') {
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
    syncFromConfig
  }
}
