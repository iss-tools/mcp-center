<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  Blocks,
  BookOpen,
  Code2,
  Copy,
  LayoutDashboard,
  RefreshCw,
  ScrollText,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Waypoints,
  Wifi,
  WifiOff,
  Wrench
} from 'lucide-vue-next'
import ApprovalPopupStack from '@/components/ApprovalPopupStack.vue'
import { Button } from '@/components/ui/button'
import OverviewView from '@/views/OverviewView.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { getDesktopBridge, pluginConfig, type PolicyConfig } from '@/types'

const AccessGuide = defineAsyncComponent(() => import('@/components/AccessGuide.vue'))
const ApprovalsView = defineAsyncComponent(() => import('@/views/ApprovalsView.vue'))
const GroupsView = defineAsyncComponent(() => import('@/views/GroupsView.vue'))
const LogsView = defineAsyncComponent(() => import('@/views/LogsView.vue'))
const McpView = defineAsyncComponent(() => import('@/views/McpView.vue'))
const OpenApiView = defineAsyncComponent(() => import('@/views/OpenApiView.vue'))
const PluginView = defineAsyncComponent(() => import('@/views/PluginView.vue'))
const SettingsView = defineAsyncComponent(() => import('@/views/SettingsView.vue'))
const SystemSettingsView = defineAsyncComponent(() => import('@/views/SystemSettingsView.vue'))
const ToolsView = defineAsyncComponent(() => import('@/views/ToolsView.vue'))

export type ConsoleTabKey =
  'overview' | 'mcps' | 'groups' | 'tools' | 'api' | 'plugins' | 'approvals' | 'logs' | 'settings' | 'system'

const ALL_TABS: ConsoleTabKey[] = [
  'overview',
  'mcps',
  'groups',
  'tools',
  'api',
  'plugins',
  'approvals',
  'logs',
  'settings',
  'system'
]

const props = withDefaults(
  defineProps<{
    /** 默认选中的菜单页 */
    defaultTab?: ConsoleTabKey
    /** 允许展示的菜单集合，默认展示全部 */
    tabs?: ConsoleTabKey[]
    /** 是否把当前页同步到 window.location.hash（嵌入外部路由系统建议 false） */
    syncHash?: boolean
    /** 是否展示左侧导航栏 */
    showSidebar?: boolean
    /** 是否展示顶部标题与状态栏 */
    showHeader?: boolean
    /** 是否展示接入指南按钮 */
    showGuide?: boolean
    /** 品牌 Logo 图片地址 */
    logoSrc?: string
    /** 是否为桌面端独立审批浮窗模式 */
    overlay?: boolean
  }>(),
  {
    defaultTab: 'overview',
    syncHash: false,
    showSidebar: true,
    showHeader: true,
    showGuide: true,
    logoSrc: '/favicon.svg',
    overlay: false
  }
)

const center = useCenter()
const { t } = useI18n()

const allowedTabs = computed<ConsoleTabKey[]>(() => {
  if (!props.tabs || props.tabs.length === 0) return ALL_TABS
  const filtered = props.tabs.filter((item) => ALL_TABS.includes(item))
  return filtered.length > 0 ? filtered : ALL_TABS
})

function openDesktopApprovals(): void {
  void getDesktopBridge()?.openApprovals?.()
}

function tabFromHash(): ConsoleTabKey {
  if (props.syncHash && typeof window !== 'undefined') {
    const key = window.location.hash.replace(/^#/, '') as ConsoleTabKey
    if (allowedTabs.value.includes(key)) return key
  }
  return allowedTabs.value.includes(props.defaultTab) ? props.defaultTab : allowedTabs.value[0]
}

const active = ref<ConsoleTabKey>(tabFromHash())

watch(active, (key) => {
  if (props.syncHash && typeof window !== 'undefined' && window.location.hash !== `#${key}`) {
    window.location.hash = key
  }
})

function onHashChange(): void {
  if (!props.syncHash) return
  const next = tabFromHash()
  if (next !== active.value) active.value = next
}

const allNav = computed<{ key: ConsoleTabKey; label: string; icon: typeof LayoutDashboard }[]>(() => [
  { key: 'overview', label: t('nav.overview'), icon: LayoutDashboard },
  { key: 'mcps', label: t('nav.mcps'), icon: Server },
  { key: 'groups', label: t('nav.groups'), icon: Waypoints },
  { key: 'tools', label: t('nav.tools'), icon: Wrench },
  { key: 'api', label: t('nav.api'), icon: Code2 },
  { key: 'plugins', label: t('nav.plugins'), icon: Blocks },
  { key: 'approvals', label: t('nav.approvals'), icon: ShieldCheck },
  { key: 'logs', label: t('nav.logs'), icon: ScrollText },
  { key: 'settings', label: t('nav.settings'), icon: Settings },
  { key: 'system', label: t('nav.system'), icon: SlidersHorizontal }
])

const nav = computed(() => allNav.value.filter((item) => allowedTabs.value.includes(item.key)))

const meta = computed(() => {
  const map: Record<ConsoleTabKey, { title: string; desc: string }> = {
    overview: { title: t('meta.overview.title'), desc: t('meta.overview.desc') },
    mcps: { title: t('meta.mcps.title'), desc: t('meta.mcps.desc') },
    groups: { title: t('meta.groups.title'), desc: t('meta.groups.desc') },
    tools: { title: t('meta.tools.title'), desc: t('meta.tools.desc') },
    api: { title: t('meta.api.title'), desc: t('meta.api.desc') },
    plugins: { title: t('meta.plugins.title'), desc: t('meta.plugins.desc') },
    approvals: { title: t('meta.approvals.title'), desc: t('meta.approvals.desc') },
    logs: { title: t('meta.logs.title'), desc: t('meta.logs.desc') },
    settings: { title: t('meta.settings.title'), desc: t('meta.settings.desc') },
    system: { title: t('meta.system.title'), desc: t('meta.system.desc') }
  }
  return map[active.value]
})

const pendingCount = computed(() => center.pendingCount.value)
const guideOpen = ref(false)
const relayState = computed(() => center.state.value?.status.relay.state ?? 'disconnected')
const relayLabel = computed(() => {
  if (relayState.value === 'connected') return t('relay.connected')
  if (relayState.value === 'connecting') return t('relay.connecting')
  if (relayState.value === 'error') return t('relay.error')
  return t('relay.disconnected')
})

const policyDisabled = computed(() => {
  const cfg = pluginConfig<PolicyConfig>(center.state.value?.config, 'policy-guard')
  return cfg ? cfg.enabled === false : false
})

async function restorePolicyGuard(): Promise<void> {
  await center.saveConfig({ plugins: { 'policy-guard': { enabled: true } } })
}

function copyMcp(): void {
  const url = center.state.value?.status.relay.mcpUrl
  if (url) void center.copyText(url, t('header.copiedMcp'))
}

onMounted(() => {
  if (props.overlay) {
    document.documentElement.style.background = 'transparent'
    document.body.style.background = 'transparent'
  } else if (props.syncHash) {
    window.addEventListener('hashchange', onHashChange)
  }
})

onUnmounted(() => {
  if (!props.overlay && props.syncHash) {
    window.removeEventListener('hashchange', onHashChange)
  }
})
</script>

<template>
  <div v-if="overlay" class="min-h-screen bg-transparent">
    <ApprovalPopupStack overlay active-tab="" @open-approvals="openDesktopApprovals" />
  </div>

  <div v-else class="min-h-screen bg-background">
    <div class="mx-auto flex w-full max-w-[1320px]">
      <aside
        v-if="showSidebar"
        class="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-card/60 px-4 py-6 lg:flex"
      >
        <div class="flex items-center gap-3 px-2">
          <img v-if="logoSrc" :src="logoSrc" alt="MCP Center" class="h-9 w-9 shrink-0 rounded-xl shadow-sm" />
          <div>
            <p class="text-sm font-semibold tracking-tight">MCP Center</p>
            <p class="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">local tool gateway</p>
          </div>
        </div>

        <nav class="mt-8 space-y-1">
          <button
            v-for="item in nav"
            :key="item.key"
            class="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm transition-colors"
            :class="
              active === item.key
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
            "
            @click="active = item.key"
          >
            <component :is="item.icon" class="h-4 w-4" />
            <span class="flex-1">{{ item.label }}</span>
            <span
              v-if="item.key === 'approvals' && pendingCount > 0"
              class="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
              :class="active === item.key ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-700'"
            >
              {{ pendingCount }}
            </span>
          </button>
        </nav>

        <button
          v-if="showGuide"
          type="button"
          class="mt-3 flex w-full items-center gap-2.5 rounded-lg border border-dashed px-3 py-2.5 text-left text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          @click="guideOpen = true"
        >
          <BookOpen class="h-4 w-4" />
          <span class="flex-1">{{ t('nav.guide') }}</span>
        </button>

        <div class="mt-auto space-y-3">
          <div class="rounded-xl border bg-background p-3">
            <div class="flex items-center gap-2 text-xs">
              <span
                class="h-2 w-2 rounded-full"
                :class="
                  relayState === 'connected'
                    ? 'bg-emerald-500'
                    : relayState === 'connecting'
                      ? 'bg-amber-500 pulse-dot'
                      : relayState === 'error'
                        ? 'bg-rose-500'
                        : 'bg-slate-300'
                "
              />
              <span class="font-medium">{{ relayLabel }}</span>
            </div>
            <p class="mono mt-2 truncate text-[10px] text-muted-foreground">
              {{ center.state.value?.config.relayUrl }}
            </p>
          </div>
          <p class="px-1 text-[10px] leading-relaxed text-muted-foreground">
            {{ t('header.localOnly') }} · v{{ center.state.value?.status.version ?? '0.1.0' }}
          </p>
        </div>
      </aside>

      <main class="min-w-0 flex-1 px-4 py-5 sm:px-6 lg:px-8 lg:py-8">
        <header
          v-if="showHeader"
          class="flex flex-col gap-4 border-b pb-5 lg:flex-row lg:items-center lg:justify-between"
        >
          <div class="flex items-center justify-between gap-2 lg:hidden">
            <div class="flex items-center gap-2">
              <img v-if="logoSrc" :src="logoSrc" alt="MCP Center" class="h-8 w-8 shrink-0 rounded-lg shadow-sm" />
              <span class="text-sm font-semibold">MCP Center</span>
            </div>
            <div class="flex items-center gap-1.5">
              <Button
                v-if="showGuide"
                variant="outline"
                size="sm"
                :aria-label="t('nav.guide')"
                @click="guideOpen = true"
              >
                <BookOpen class="h-3.5 w-3.5" />
              </Button>
              <Button variant="outline" size="sm" @click="copyMcp">
                <Copy class="h-3.5 w-3.5" />
                {{ t('header.mcpShort') }}
              </Button>
            </div>
          </div>

          <div class="hidden lg:block">
            <h1 class="text-xl font-semibold tracking-tight">{{ meta.title }}</h1>
            <p class="mt-1 text-sm text-muted-foreground">{{ meta.desc }}</p>
          </div>

          <div class="hidden items-center gap-2 lg:flex">
            <div class="flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs text-muted-foreground">
              <component
                :is="center.connected.value ? Wifi : WifiOff"
                class="h-3.5 w-3.5"
                :class="center.connected.value ? 'text-emerald-600' : 'text-rose-500'"
              />
              {{ center.connected.value ? t('header.consoleOnline') : t('header.consoleOffline') }}
            </div>
            <Button variant="outline" size="sm" @click="center.refresh()">
              <RefreshCw class="h-3.5 w-3.5" />
              {{ t('header.refresh') }}
            </Button>
            <Button size="sm" @click="copyMcp">
              <Copy class="h-3.5 w-3.5" />
              {{ t('header.copyMcp') }}
            </Button>
          </div>
        </header>

        <div v-if="showSidebar" class="mt-3 flex gap-1 overflow-x-auto pb-1 lg:hidden">
          <button
            v-for="item in nav"
            :key="item.key"
            class="flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs"
            :class="
              active === item.key
                ? 'border-transparent bg-primary text-primary-foreground'
                : 'bg-card text-muted-foreground'
            "
            @click="active = item.key"
          >
            <component :is="item.icon" class="h-3.5 w-3.5" />
            {{ item.label }}
            <span v-if="item.key === 'approvals' && pendingCount > 0" class="text-[10px]">{{ pendingCount }}</span>
          </button>
        </div>

        <div
          v-if="policyDisabled"
          class="mt-5 flex flex-col gap-3 rounded-xl border-2 border-rose-500 bg-rose-50 px-4 py-3 text-rose-900 shadow-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <div class="flex items-start gap-2.5">
            <ShieldAlert class="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <div class="text-xs leading-relaxed">
              <span class="font-bold">{{ t('warning.policyDisabledTitle') }}</span>
              {{ t('warning.policyDisabledDesc') }}
            </div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              class="h-7 border-rose-300 bg-white text-[11px] text-rose-700"
              @click="active = 'plugins'"
            >
              {{ t('warning.viewPolicy') }}
            </Button>
            <Button
              size="sm"
              class="h-7 bg-rose-600 text-[11px] text-white hover:bg-rose-700"
              :disabled="center.busy.value"
              @click="restorePolicyGuard"
            >
              <ShieldCheck class="h-3.5 w-3.5" />
              {{ t('warning.restorePolicy') }}
            </Button>
          </div>
        </div>

        <div
          v-if="center.error.value"
          class="mt-5 flex flex-col gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p class="font-medium">{{ t('warning.serverDisconnected') }}</p>
            <p class="mt-1 text-xs">{{ center.error.value }}</p>
          </div>
          <Button variant="outline" size="sm" class="border-rose-200 bg-white text-rose-700" @click="center.refresh()">
            {{ t('warning.retry') }}
          </Button>
        </div>

        <div class="mt-6">
          <OverviewView v-if="active === 'overview'" @navigate="active = $event" />
          <McpView v-else-if="active === 'mcps'" />
          <GroupsView v-else-if="active === 'groups'" />
          <ToolsView v-else-if="active === 'tools'" />
          <OpenApiView v-else-if="active === 'api'" />
          <PluginView v-else-if="active === 'plugins'" />
          <ApprovalsView v-else-if="active === 'approvals'" />
          <LogsView v-else-if="active === 'logs'" />
          <SettingsView v-else-if="active === 'settings'" />
          <SystemSettingsView v-else-if="active === 'system'" />
        </div>
      </main>
    </div>

    <AccessGuide v-if="guideOpen" :open="guideOpen" @close="guideOpen = false" />
    <ApprovalPopupStack :active-tab="active" @open-approvals="active = 'approvals'" />

    <transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="translate-y-2 opacity-0"
      enter-to-class="translate-y-0 opacity-100"
      leave-active-class="transition duration-100 ease-in"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="center.toast.value"
        class="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-full bg-primary px-4 py-2 text-xs text-primary-foreground shadow-lg"
      >
        {{ center.toast.value }}
      </div>
    </transition>
  </div>
</template>
