<script setup lang="ts">
import { computed, onMounted, onUnmounted, provide, watch } from 'vue'
import { CENTER_CLIENT_KEY, createCenterClient } from '@/composables/useCenter'
import {
  configureI18n,
  setLocaleMessages,
  useI18n,
  type LocaleMessageOverrides,
  type LocaleStorageAdapter
} from '@/composables/useI18n'
import { configureTheme, useTheme, type ThemeStorageAdapter } from '@/composables/useTheme'
import type { CenterApi, CenterApiEndpoints, CenterRealtimeClient } from '@/lib/api'
import type { LocalePreference, ThemeMode } from '@/types'

const props = withDefaults(
  defineProps<{
    /** MCP Center 后端地址（默认同源）。 */
    baseUrl?: string
    /** 自定义 WebSocket 地址。 */
    wsUrl?: string
    /** 动态请求头（如鉴权 Bearer Token）。 */
    getHeaders?: () => Record<string, string> | Promise<Record<string, string>>
    /** 401 未授权回调。 */
    onUnauthorized?: () => void
    /** 自定义后端接口路径映射。 */
    endpoints?: Partial<CenterApiEndpoints>
    /** 全局请求路径改写函数。 */
    resolvePath?: (path: string) => string
    /** 自定义 API 客户端实现（可替换默认 HTTP 请求层）。 */
    api?: CenterApi
    /** 自定义实时事件客户端实现（可替换默认 WebSocket）。 */
    realtime?: CenterRealtimeClient
    /** 外部指定的语言，不传则跟随当前 i18n 状态。 */
    locale?: LocalePreference
    /** 覆盖或定制内置翻译词条。 */
    messages?: LocaleMessageOverrides
    /** 外部指定的主题模式（light / dark / auto），不传则跟随当前主题状态。 */
    theme?: ThemeMode
    /** 是否将主题同步到 document.documentElement 与持久化存储（嵌入外部系统默认 false）。 */
    syncTheme?: boolean
    /** 是否将语言同步到 document.documentElement 与持久化存储（嵌入外部系统默认 false）。 */
    syncLocale?: boolean
    /** 单独控制是否持久化主题（未传时跟随 syncTheme）。 */
    persistTheme?: boolean
    /** 单独控制是否持久化语言（未传时跟随 syncLocale）。 */
    persistLocale?: boolean
    /** 自定义主题 localStorage 键名。 */
    themeStorageKey?: string
    /** 自定义语言 localStorage 键名。 */
    localeStorageKey?: string
    /** 自定义主题读写存储适配器（支持同步或异步）。 */
    themeStorage?: ThemeStorageAdapter
    /** 自定义语言读写存储适配器（支持同步或异步）。 */
    localeStorage?: LocaleStorageAdapter
    /** 挂载时是否自动连接后端并建立实时事件订阅（默认 true）。 */
    autoStart?: boolean
  }>(),
  {
    syncTheme: false,
    syncLocale: false,
    autoStart: true
  }
)

configureTheme({
  syncDocument: props.syncTheme,
  persist: props.persistTheme ?? props.syncTheme,
  storageKey: props.themeStorageKey,
  storage: props.themeStorage
})
configureI18n({
  syncDocumentLang: props.syncLocale,
  persist: props.persistLocale ?? props.syncLocale,
  storageKey: props.localeStorageKey,
  storage: props.localeStorage,
  messages: props.messages
})

const themeState = useTheme()
const i18nState = useI18n()

watch(
  () => props.locale,
  (next) => {
    if (next) i18nState.setLocale(next)
  },
  { immediate: true }
)

watch(
  () => props.messages,
  (next) => {
    if (next !== undefined) setLocaleMessages(next)
  }
)

watch(
  () => props.theme,
  (next) => {
    if (next) themeState.setTheme(next)
  },
  { immediate: true }
)

const client = createCenterClient({
  api: props.api,
  realtime: props.realtime,
  baseUrl: props.baseUrl,
  wsUrl: props.wsUrl,
  getHeaders: props.getHeaders,
  onUnauthorized: props.onUnauthorized,
  endpoints: props.endpoints,
  resolvePath: props.resolvePath,
  syncTheme: props.syncTheme,
  syncLocale: props.syncLocale
})

provide(CENTER_CLIENT_KEY, client)

const darkClass = computed(() => {
  if (props.theme === 'dark') return true
  if (props.theme === 'light') return false
  return themeState.isDark.value
})

onMounted(() => {
  if (props.autoStart) void client.start()
})

onUnmounted(() => {
  if (props.autoStart) client.stop()
})

defineExpose({ client })
</script>

<template>
  <div class="mcp-center-ui" :class="{ dark: darkClass }">
    <slot :client="client" />
  </div>
</template>
