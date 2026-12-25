<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  BookOpen,
  Globe,
  LayoutDashboard,
  RefreshCw,
  ScrollText,
  Server,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Wifi,
  WifiOff
} from 'lucide-vue-next'
import ApprovalPopupStack from '@/components/ApprovalPopupStack.vue'
import { Button } from '@/components/ui/button'
import OverviewView from '@/views/OverviewView.vue'
import type { CapabilitiesSubTab } from '@/views/CapabilitiesView.vue'
import type { ConnectSubTab } from '@/views/ConnectView.vue'
import type { SecuritySubTab } from '@/views/SecurityView.vue'
import type { SystemSubTab } from '@/views/SystemSettingsView.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { getDesktopBridge, pluginConfig, type PolicyConfig } from '@/types'

const AccessGuide = defineAsyncComponent(() => import('@/components/AccessGuide.vue'))
const CapabilitiesView = defineAsyncComponent(() => import('@/views/CapabilitiesView.vue'))
const SecurityView = defineAsyncComponent(() => import('@/views/SecurityView.vue'))
const LogsView = defineAsyncComponent(() => import('@/views/LogsView.vue'))
const ConnectView = defineAsyncComponent(() => import('@/views/ConnectView.vue'))
const SystemSettingsView = defineAsyncComponent(() => import('@/views/SystemSettingsView.vue'))

export type ConsoleTabKey = 'overview' | 'capabilities' | 'security' | 'logs' | 'connect' | 'system'

const ALL_TABS: ConsoleTabKey[] = ['overview', 'capabilities', 'security', 'logs', 'connect', 'system']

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
const capabilitiesSubTab = ref<CapabilitiesSubTab>('mcps')
const securitySubTab = ref<SecuritySubTab>('approvals')
const connectSubTab = ref<ConnectSubTab>('ingress')
const systemSubTab = ref<SystemSubTab>('general')

function navigate(tab: string, subTab?: string): void {
  if (!allowedTabs.value.includes(tab as ConsoleTabKey)) return
  const target = tab as ConsoleTabKey
  if (target === 'capabilities' && (subTab === 'mcps' || subTab === 'groups' || subTab === 'tools')) {
    capabilitiesSubTab.value = subTab
  } else if (target === 'security' && (subTab === 'approvals' || subTab === 'policy' || subTab === 'plugins')) {
    securitySubTab.value = subTab
  } else if (target === 'connect' && (subTab === 'ingress' || subTab === 'auth' || subTab === 'api')) {
    connectSubTab.value = subTab
  } else if (target === 'system' && (subTab === 'general' || subTab === 'workspace' || subTab === 'network')) {
    systemSubTab.value = subTab
  }
  active.value = target
}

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

interface NavItem {
  key: ConsoleTabKey
  label: string
  icon: typeof LayoutDashboard
  group: 'workspace' | 'security' | 'system'
}

const allNav = computed<NavItem[]>(() => [
  { key: 'overview', label: t('nav.overview'), icon: LayoutDashboard, group: 'workspace' },
  { key: 'capabilities', label: t('nav.capabilities'), icon: Server, group: 'workspace' },
  { key: 'security', label: t('nav.security'), icon: ShieldCheck, group: 'security' },
  { key: 'logs', label: t('nav.logs'), icon: ScrollText, group: 'security' },
  { key: 'connect', label: t('nav.connect'), icon: Globe, group: 'system' },
  { key: 'system', label: t('nav.system'), icon: SlidersHorizontal, group: 'system' }
])

const nav = computed(() => allNav.value.filter((item) => allowedTabs.value.includes(item.key)))

const navGroups = computed(() => {
  const sections: { key: NavItem['group']; label: string; items: NavItem[] }[] = [
    { key: 'workspace', label: t('nav.group.workspace'), items: [] },
    { key: 'security', label: t('nav.group.security'), items: [] },
    { key: 'system', label: t('nav.group.system'), items: [] }
  ]
  for (const item of nav.value) {
    sections.find((s) => s.key === item.group)?.items.push(item)
  }
  return sections.filter((s) => s.items.length > 0)
})

const meta = computed(() => {
  const map: Record<ConsoleTabKey, { title: string; desc: string }> = {
    overview: { title: t('meta.overview.title'), desc: t('meta.overview.desc') },
    capabilities: { title: t('meta.capabilities.title'), desc: t('meta.capabilities.desc') },
    security: { title: t('meta.security.title'), desc: t('meta.security.desc') },
    logs: { title: t('meta.logs.title'), desc: t('meta.logs.desc') },
    connect: { title: t('meta.connect.title'), desc: t('meta.connect.desc') },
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

        <nav class="mt-7 space-y-5">
          <div v-for="section in navGroups" :key="section.key" class="space-y-1">
            <p class="px-3 text-[10px] font-medium uppercase tracking-wider text-muted-foreground/80">
              {{ section.label }}
            </p>
            <button
              v-for="item in section.items"
              :key="item.key"
              class="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition-colors"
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
                v-if="item.key === 'security' && pendingCount > 0"
                class="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
                :class="active === item.key ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-700'"
              >
                {{ pendingCount }}
              </span>
            </button>
          </div>
        </nav>

        <div class="mt-auto space-y-2 border-t pt-4">
          <div class="flex items-center justify-between px-2 text-xs">
            <span class="flex items-center gap-2 text-muted-foreground">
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
              {{ relayLabel }}
            </span>
            <span class="text-[10px] text-muted-foreground">v{{ center.state.value?.status.version ?? '0.1.0' }}</span>
          </div>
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
              <Button variant="outline" size="sm" @click="center.refresh()">
                <RefreshCw class="h-3.5 w-3.5" />
              </Button>
              <Button v-if="showGuide" size="sm" @click="guideOpen = true">
                <BookOpen class="h-3.5 w-3.5" />
                {{ t('nav.guide') }}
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
            <Button v-if="showGuide" size="sm" @click="guideOpen = true">
              <BookOpen class="h-3.5 w-3.5" />
              {{ t('nav.guide') }}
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
            <span v-if="item.key === 'security' && pendingCount > 0" class="text-[10px]">{{ pendingCount }}</span>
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
              @click="navigate('security', 'policy')"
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
          <OverviewView v-if="active === 'overview'" @navigate="navigate" />
          <CapabilitiesView v-else-if="active === 'capabilities'" v-model:sub-tab="capabilitiesSubTab" />
          <SecurityView v-else-if="active === 'security'" v-model:sub-tab="securitySubTab" @navigate="navigate" />
          <LogsView v-else-if="active === 'logs'" />
          <ConnectView v-else-if="active === 'connect'" v-model:sub-tab="connectSubTab" />
          <SystemSettingsView v-else-if="active === 'system'" v-model:sub-tab="systemSubTab" @navigate="navigate" />
        </div>
      </main>
    </div>

    <AccessGuide v-if="guideOpen" :open="guideOpen" @close="guideOpen = false" />
    <ApprovalPopupStack :active-tab="active" @open-approvals="navigate('security', 'approvals')" />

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
