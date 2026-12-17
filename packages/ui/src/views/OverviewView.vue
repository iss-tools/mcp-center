<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Copy,
  FolderGit2,
  RadioTower,
  ScrollText,
  ShieldCheck,
  Wrench,
  XCircle
} from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { addressesFor } from '@/lib/addresses'
import type { McpProbeResult } from '@/lib/api'
import { decisionLabel, formatTime, shortTime } from '@/lib/utils'
import { pluginConfig, type PolicyConfig } from '@/types'

const emit = defineEmits<{
  navigate: [tab: string, subTab?: string]
}>()

const center = useCenter()
const { t } = useI18n()
const state = center.state

const guard = computed(() => pluginConfig<PolicyConfig>(state.value?.config, 'policy-guard'))

const relay = computed(() => state.value?.status.relay)
const relayLabel = computed(() => {
  const value = relay.value?.state
  if (value === 'connected') return t('relay.connected')
  if (value === 'connecting') return t('relay.connecting')
  if (value === 'error') return t('relay.error')
  return t('relay.disconnected')
})

const relayTone = computed(() => {
  const value = relay.value?.state
  if (value === 'connected') return 'bg-emerald-500'
  if (value === 'connecting') return 'bg-amber-500 pulse-dot'
  if (value === 'error') return 'bg-rose-500'
  return 'bg-slate-300'
})

const stats = computed<
  {
    label: string
    value: string
    hint: string
    icon: typeof Wrench
    tab: string
    subTab?: string
    accent?: boolean
  }[]
>(() => [
  {
    label: t('overview.stat.tools'),
    value: String(state.value?.status.toolCount ?? 0),
    hint: t('overview.stat.toolsHint', {
      servers: state.value?.status.serverCount ?? 0,
      ready: state.value?.status.readyServers ?? 0
    }),
    icon: Wrench,
    tab: 'capabilities',
    subTab: 'tools'
  },
  {
    label: t('overview.stat.pending'),
    value: String(center.pendingCount.value),
    hint: t('overview.stat.pendingHint'),
    icon: ShieldCheck,
    tab: 'security',
    subTab: 'approvals',
    accent: center.pendingCount.value > 0
  },
  {
    label: t('overview.stat.logs'),
    value: String(center.logs.value.length),
    hint: t('overview.stat.logsHint'),
    icon: ScrollText,
    tab: 'logs'
  },
  {
    label: t('overview.stat.roots'),
    value: String(guard.value?.roots.length ?? 0),
    hint: t('overview.stat.rootsHint', { rules: guard.value?.rules.length ?? 0 }),
    icon: FolderGit2,
    tab: 'system',
    subTab: 'workspace'
  }
])

const recent = computed(() => center.logs.value.slice(0, 8))

const localUrl = computed(() => addressesFor(state.value?.status, 'all').local)
const publicUrl = computed(() => state.value?.status.ingress.mcpUrl ?? '')

const probingLocal = ref(false)
const localProbeResult = ref<McpProbeResult | null>(null)
const probingPublic = ref(false)
const publicProbeResult = ref<McpProbeResult | null>(null)

watch(localUrl, () => {
  localProbeResult.value = null
})

watch(publicUrl, () => {
  publicProbeResult.value = null
})

async function runLocalProbe(): Promise<void> {
  if (probingLocal.value || !localUrl.value) return
  probingLocal.value = true
  localProbeResult.value = null
  try {
    localProbeResult.value = await center.testMcpEndpoint({ mode: 'local' })
  } finally {
    probingLocal.value = false
  }
}

async function runPublicProbe(): Promise<void> {
  if (probingPublic.value || !publicUrl.value) return
  probingPublic.value = true
  publicProbeResult.value = null
  try {
    publicProbeResult.value = await center.testMcpEndpoint({ mode: 'relay' })
  } finally {
    probingPublic.value = false
  }
}

function tone(decision?: string): string {
  if (decision === 'allow') return 'bg-emerald-50 text-emerald-700 border-emerald-200'
  if (decision === 'deny') return 'bg-rose-50 text-rose-700 border-rose-200'
  if (decision === 'ask') return 'bg-amber-50 text-amber-700 border-amber-200'
  return 'bg-slate-50 text-slate-600 border-slate-200'
}
</script>

<template>
  <div v-if="!state" class="space-y-4">
    <Card class="p-8 text-sm text-muted-foreground">{{ t('overview.loading') }}</Card>
  </div>

  <div v-else class="space-y-6">
    <section class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <button
        v-for="item in stats"
        :key="item.label"
        type="button"
        class="group relative overflow-hidden rounded-xl border bg-card p-5 text-left shadow-sm transition-colors hover:border-primary/40 hover:bg-secondary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        @click="emit('navigate', item.tab, item.subTab)"
      >
        <div class="flex items-start justify-between">
          <div>
            <p class="text-xs font-medium uppercase tracking-wider text-muted-foreground">{{ item.label }}</p>
            <p class="mt-3 text-3xl font-semibold tracking-tight" :class="item.accent ? 'text-amber-600' : ''">
              {{ item.value }}
            </p>
            <p class="mt-1 text-xs text-muted-foreground">{{ item.hint }}</p>
          </div>
          <div
            class="rounded-lg border bg-secondary/60 p-2 text-muted-foreground transition-colors group-hover:border-primary/30 group-hover:text-foreground"
          >
            <component :is="item.icon" class="h-4 w-4" />
          </div>
        </div>
      </button>
    </section>

    <div class="grid gap-6 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
      <Card class="min-w-0 overflow-hidden">
        <div class="flex flex-col gap-3 border-b p-5 sm:flex-row sm:items-center sm:justify-between">
          <div class="min-w-0">
            <div class="flex items-center gap-2 text-sm font-semibold">
              <RadioTower class="h-4 w-4 text-muted-foreground" />
              {{ t('overview.endpointTitle') }}
            </div>
            <p class="mt-1 text-xs text-muted-foreground">{{ t('overview.endpointDesc') }}</p>
          </div>
          <div class="flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1 text-xs">
            <span class="h-2 w-2 rounded-full" :class="relayTone" />
            {{ relayLabel }}
          </div>
        </div>

        <div class="space-y-3 p-5">
          <div class="rounded-lg border bg-secondary/40 p-3.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {{ t('overview.localEndpoint') }}
              </p>
              <div class="flex items-center gap-1.5">
                <Button variant="outline" size="sm" :disabled="probingLocal || !localUrl" @click="runLocalProbe">
                  <Activity class="h-3.5 w-3.5" :class="probingLocal ? 'animate-pulse' : ''" />
                  {{ probingLocal ? t('probe.testing') : t('probe.test') }}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  :disabled="!localUrl"
                  @click="center.copyText(localUrl, t('header.copiedMcp'))"
                >
                  <Copy class="h-3.5 w-3.5" />
                  {{ t('common.copy') }}
                </Button>
              </div>
            </div>
            <code class="mono mt-2 block whitespace-pre-wrap break-all text-xs leading-relaxed text-foreground/90">
              {{ localUrl }}
            </code>
            <p
              v-if="localProbeResult"
              class="mt-3 flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px]"
              :class="
                localProbeResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-rose-200 bg-rose-50 text-rose-700'
              "
            >
              <CheckCircle2 v-if="localProbeResult.ok" class="h-3.5 w-3.5 shrink-0" />
              <XCircle v-else class="h-3.5 w-3.5 shrink-0" />
              <span class="break-all">
                {{
                  localProbeResult.ok
                    ? t('probe.ok', { tools: localProbeResult.toolCount ?? 0, ms: localProbeResult.durationMs })
                    : t('probe.fail', {
                        error: localProbeResult.error ?? 'Unknown error',
                        ms: localProbeResult.durationMs
                      })
                }}
              </span>
            </p>
          </div>

          <div class="rounded-lg border bg-secondary/40 p-3.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <p class="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {{ t('overview.publicEndpoint') }}
              </p>
              <div v-if="publicUrl" class="flex items-center gap-1.5">
                <Button variant="outline" size="sm" :disabled="probingPublic" @click="runPublicProbe">
                  <Activity class="h-3.5 w-3.5" :class="probingPublic ? 'animate-pulse' : ''" />
                  {{ probingPublic ? t('probe.testing') : t('probe.test') }}
                </Button>
                <Button variant="outline" size="sm" @click="center.copyText(publicUrl, t('common.copiedPublicUrl'))">
                  <Copy class="h-3.5 w-3.5" />
                  {{ t('common.copy') }}
                </Button>
              </div>
            </div>
            <code
              v-if="publicUrl"
              class="mono mt-2 block whitespace-pre-wrap break-all text-xs leading-relaxed text-foreground/90"
            >
              {{ publicUrl }}
            </code>
            <p v-else class="mt-2 text-xs text-muted-foreground">{{ t('overview.noPublicEndpoint') }}</p>
            <p
              v-if="publicProbeResult"
              class="mt-3 flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px]"
              :class="
                publicProbeResult.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-rose-200 bg-rose-50 text-rose-700'
              "
            >
              <CheckCircle2 v-if="publicProbeResult.ok" class="h-3.5 w-3.5 shrink-0" />
              <XCircle v-else class="h-3.5 w-3.5 shrink-0" />
              <span class="break-all">
                {{
                  publicProbeResult.ok
                    ? t('probe.ok', { tools: publicProbeResult.toolCount ?? 0, ms: publicProbeResult.durationMs })
                    : t('probe.fail', {
                        error: publicProbeResult.error ?? 'Unknown error',
                        ms: publicProbeResult.durationMs
                      })
                }}
              </span>
            </p>
          </div>
        </div>
      </Card>

      <Card class="min-w-0">
        <div class="flex items-center justify-between gap-3 border-b p-5">
          <div class="min-w-0">
            <p class="text-sm font-semibold">{{ t('overview.recentTitle') }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ t('overview.recentDesc') }}</p>
          </div>
          <Button variant="ghost" size="sm" @click="emit('navigate', 'logs')">
            {{ t('nav.logs') }}
            <ArrowUpRight class="h-3.5 w-3.5" />
          </Button>
        </div>
        <div class="divide-y">
          <div v-if="recent.length === 0" class="p-5 text-sm text-muted-foreground">
            {{ t('overview.recentEmpty') }}
          </div>
          <div v-for="entry in recent" :key="entry.id" class="flex gap-3 p-4">
            <div
              class="mt-1 h-2 w-2 shrink-0 rounded-full"
              :class="
                entry.level === 'error' ? 'bg-rose-500' : entry.level === 'warn' ? 'bg-amber-500' : 'bg-emerald-500'
              "
            />
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between gap-3">
                <span class="mono text-xs font-medium">{{ entry.tool }}</span>
                <span class="shrink-0 text-[11px] text-muted-foreground">{{ shortTime(entry.time) }}</span>
              </div>
              <p class="mt-1 truncate text-xs text-muted-foreground" :title="entry.message">{{ entry.message }}</p>
              <div class="mt-2 flex items-center gap-2">
                <span class="rounded-full border px-2 py-0.5 text-[10px]" :class="tone(entry.decision)">
                  {{ decisionLabel(entry.decision) }}
                </span>
                <span v-if="entry.durationMs !== undefined" class="text-[10px] text-muted-foreground">
                  {{ entry.durationMs }} ms
                </span>
              </div>
            </div>
          </div>
        </div>
      </Card>
    </div>

    <button
      type="button"
      class="group block w-full rounded-xl border bg-card p-5 text-left shadow-sm transition-colors hover:border-primary/40 hover:bg-secondary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      @click="emit('navigate', 'system', 'workspace')"
    >
      <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div class="flex items-start gap-3">
          <div
            class="rounded-lg border bg-secondary/50 p-2 text-muted-foreground transition-colors group-hover:border-primary/30 group-hover:text-foreground"
          >
            <FolderGit2 class="h-4 w-4" />
          </div>
          <div>
            <p class="text-sm font-semibold">{{ t('overview.workspace') }}</p>
            <p class="mono mt-1 break-all text-xs text-muted-foreground">{{ state.config.workspace }}</p>
          </div>
        </div>
        <div class="flex flex-wrap gap-4 text-xs text-muted-foreground">
          <span class="inline-flex items-center gap-1">
            <Clock class="h-3.5 w-3.5" />
            {{ t('overview.startedAt', { time: formatTime(state.status.startedAt) }) }}
          </span>
          <span class="inline-flex items-center gap-1">
            <ShieldCheck class="h-3.5 w-3.5" />
            {{ t('overview.approvalTimeout', { sec: Math.round(state.config.approvalTimeoutMs / 1000) }) }}
          </span>
          <span class="inline-flex items-center gap-1">
            <ArrowUpRight class="h-3.5 w-3.5" />
            v{{ state.status.version }}
          </span>
        </div>
      </div>
    </button>
  </div>
</template>
