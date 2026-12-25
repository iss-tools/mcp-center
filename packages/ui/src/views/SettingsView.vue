<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  Activity,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Globe,
  KeyRound,
  Link2,
  Plug,
  Save,
  Server,
  Unplug,
  XCircle
} from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import type { McpProbeResult } from '@/lib/api'
import { formatTime } from '@/lib/utils'
import { getDesktopBridge } from '@/types'

const emit = defineEmits<{
  'open-auth': []
}>()

const center = useCenter()
const { t } = useI18n()
const state = center.state
const customOrigin = ref('')
const useAsRelay = ref(false)

const config = computed(() => state.value?.config)
const relay = computed(() => state.value?.status.relay)
const localRelay = computed(() => state.value?.status.localRelay)
const ingress = computed(() => state.value?.status.ingress)

const isCloudflareMode = computed(
  () => ingress.value?.mode === 'cloudflare-quick' || ingress.value?.mode === 'cloudflare-named'
)
const tunnelActive = computed(
  () => Boolean(ingress.value?.publicOrigin) && isCloudflareMode.value && ingress.value?.state === 'running'
)
const tunnelStale = computed(() => isCloudflareMode.value && ingress.value?.state === 'stale')
const probing = ref(false)
const probeResult = ref<McpProbeResult | null>(null)

watch(
  () => [ingress.value?.publicOrigin, ingress.value?.state] as const,
  () => {
    probeResult.value = null
  }
)

async function testIngress(): Promise<void> {
  if (probing.value) return
  probing.value = true
  probeResult.value = null
  try {
    probeResult.value = await center.testMcpEndpoint({ mode: 'relay' })
  } finally {
    probing.value = false
  }
}
const tunnelNamed = computed(() => ingress.value?.kind === 'named')
const renewLabel = computed(() => (tunnelNamed.value ? t('settings.cf.renewNamed') : t('settings.cf.renewQuick')))
const namedHostname = ref('')
const pickingNamed = ref(false)
const authReady = computed(() => ingress.value?.authReady === true)

watch(
  () => ingress.value?.hostname,
  (value) => {
    if (value && !namedHostname.value) namedHostname.value = value
  },
  { immediate: true }
)

watch(tunnelActive, (active) => {
  if (active) pickingNamed.value = false
})

function pickQuick(): void {
  pickingNamed.value = false
  void center.startTunnel(undefined, 'quick')
}

const pendingHostname = ref('')

async function startNamed(): Promise<void> {
  const hostname = namedHostname.value.trim()
  if (!hostname) return
  if (!authReady.value) {
    pendingHostname.value = hostname
    await beginAuth()
    return
  }
  void center.startTunnel(hostname)
}

watch(authReady, (ready) => {
  if (!ready || !pendingHostname.value) return
  const hostname = pendingHostname.value
  pendingHostname.value = ''
  center.showToast(t('settings.cf.authDoneToast'))
  void center.startTunnel(hostname)
})

watch(
  () => ingress.value?.authLogin?.state,
  (stateVal) => {
    if (stateVal === 'failed') pendingHostname.value = ''
  }
)

function safeExternalUrl(raw?: string): string {
  if (!raw) return ''
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString()
  } catch {
    // invalid URL
  }
  return ''
}

const authChecking = ref(false)
const authLogin = computed(() => ingress.value?.authLogin)
const authPending = computed(() => authLogin.value?.state === 'pending')
const authLink = computed(() => safeExternalUrl(authLogin.value?.url))

async function refreshAuth(): Promise<void> {
  authChecking.value = true
  try {
    await center.refresh()
  } finally {
    authChecking.value = false
  }
}

async function beginAuth(): Promise<void> {
  const status = await center.startAuthLogin()
  const safeUrl = safeExternalUrl(status?.url)
  if (safeUrl) {
    const desktop = getDesktopBridge()
    if (desktop?.openExternal) {
      try {
        await desktop.openExternal(safeUrl)
      } catch {
        center.showToast(t('settings.cf.authOpenLink'))
      }
    } else {
      const opened = window.open(safeUrl, '_blank', 'noopener,noreferrer')
      if (!opened) {
        center.showToast(t('settings.cf.authOpenLink'))
      }
    }
  }
  if (status?.state === 'done') void refreshAuth()
}

function renewTunnel(): void {
  void center.startTunnel()
}

const relayTone = computed(() => {
  const value = relay.value?.state
  if (value === 'connected') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  if (value === 'connecting') return 'border-amber-200 bg-amber-50 text-amber-700'
  if (value === 'error') return 'border-rose-200 bg-rose-50 text-rose-700'
  return 'border-slate-200 bg-slate-50 text-slate-600'
})

const ingressTone = computed(() => {
  const value = ingress.value?.state
  if (value === 'running') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  if (value === 'starting') return 'border-amber-200 bg-amber-50 text-amber-700'
  if (value === 'stale') return 'border-amber-200 bg-amber-50 text-amber-700'
  if (value === 'error') return 'border-rose-200 bg-rose-50 text-rose-700'
  return 'border-slate-200 bg-slate-50 text-slate-600'
})

const ingressLabel = computed(() => {
  const value = ingress.value?.state
  if (value === 'stale') return t('settings.ingress.stale')
  if (value === 'running') {
    if (ingress.value?.verifying) return t('settings.ingress.verifying')
    return ingress.value?.mode === 'custom'
      ? t('settings.ingress.custom')
      : tunnelNamed.value
        ? t('settings.ingress.named')
        : t('settings.ingress.quick')
  }
  if (value === 'starting') return t('settings.ingress.starting')
  if (value === 'error') return t('settings.ingress.error')
  return t('settings.ingress.localOnly')
})

watch(
  () => [ingress.value?.publicOrigin, ingress.value?.mode] as const,
  ([origin, mode]) => {
    if (origin && mode === 'custom') customOrigin.value = origin
  },
  { immediate: true }
)

const relayUrlDraft = ref<string | null>(null)
const relayUrlValue = computed({
  get: () => relayUrlDraft.value ?? config.value?.relayUrl ?? '',
  set: (value: string) => {
    relayUrlDraft.value = value
  }
})

const channelDraft = ref<string | null>(null)
const channelValue = computed({
  get: () => channelDraft.value ?? config.value?.channel ?? '',
  set: (value: string) => {
    channelDraft.value = value
  }
})

const autoConnectDraft = ref<boolean | null>(null)
const autoConnectValue = computed({
  get: () => autoConnectDraft.value ?? config.value?.autoConnect ?? true,
  set: (value: boolean) => {
    autoConnectDraft.value = value
  }
})

const showMultiNodeGuide = ref(false)
const relayGuideOrigin = computed(() => {
  const raw =
    ingress.value?.state === 'running' && ingress.value?.publicOrigin
      ? ingress.value.publicOrigin
      : relayUrlValue.value || 'http://127.0.0.1:8787'
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'ws:') parsed.protocol = 'http:'
    else if (parsed.protocol === 'wss:') parsed.protocol = 'https:'
    return parsed.origin
  } catch {
    return raw.replace(/\/+$/, '')
  }
})
const relayGuideChannel = computed(() => (channelValue.value || '<channel>').trim())

function regenerate(): void {
  if (!config.value) return
  const bytes = crypto.getRandomValues(new Uint8Array(18))
  channelDraft.value = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

async function rotateNow(): Promise<void> {
  if (!window.confirm(t('overview.rotateConfirm'))) return
  const ok = await center.rotateChannel()
  if (ok) channelDraft.value = null
}

async function save(): Promise<void> {
  if (!config.value) return
  const saved = await center.saveConfig({
    relayUrl: relayUrlValue.value,
    channel: channelValue.value,
    autoConnect: autoConnectValue.value
  })
  if (saved) {
    relayUrlDraft.value = null
    channelDraft.value = null
    autoConnectDraft.value = null
  }
}

async function saveCustom(): Promise<void> {
  const ok = await center.saveCustomIngress(customOrigin.value, useAsRelay.value)
  if (ok && ingress.value?.publicOrigin) customOrigin.value = ingress.value.publicOrigin
}
</script>

<template>
  <div v-if="!config" class="space-y-4">
    <Card class="p-8 text-sm text-muted-foreground">{{ t('settings.loading') }}</Card>
  </div>

  <div v-else class="space-y-6">
    <Card class="overflow-hidden">
      <div class="flex flex-col gap-3 border-b p-5 sm:flex-row sm:items-center sm:justify-between">
        <div class="flex gap-3">
          <div
            class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border bg-secondary/50 text-muted-foreground"
          >
            <Link2 class="h-4 w-4" />
          </div>
          <div>
            <h2 class="text-sm font-semibold">{{ t('settings.relayTitle') }}</h2>
            <p class="mt-1 text-xs text-muted-foreground">{{ t('settings.relayDesc') }}</p>
          </div>
        </div>
        <span class="w-fit rounded-full border px-3 py-1 text-xs" :class="relayTone">
          {{
            relay?.state === 'connected'
              ? t('settings.relay.connected')
              : relay?.state === 'connecting'
                ? t('settings.relay.connecting')
                : relay?.state === 'error'
                  ? t('settings.relay.error')
                  : t('settings.relay.disconnected')
          }}
        </span>
      </div>

      <div class="grid gap-5 p-5 lg:grid-cols-2">
        <div class="rounded-lg border p-4 lg:col-span-2">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-3">
              <div
                class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-secondary/50 text-muted-foreground"
              >
                <Server class="h-3.5 w-3.5" />
              </div>
              <div class="min-w-0">
                <p class="text-xs font-medium">{{ t('settings.localRelay') }}</p>
                <code class="mono mt-0.5 block break-all text-[11px] text-muted-foreground">{{ localRelay?.url }}</code>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <span
                class="rounded-full border px-2.5 py-0.5 text-[11px]"
                :class="
                  localRelay?.running
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                "
              >
                {{
                  localRelay?.running
                    ? localRelay?.managed
                      ? t('settings.localRelay.managed')
                      : t('settings.localRelay.external')
                    : t('settings.localRelay.stopped')
                }}
              </span>
              <Button
                v-if="!localRelay?.running"
                size="sm"
                :disabled="center.busy.value"
                @click="center.localRelayAction('start')"
              >
                {{ t('settings.localRelay.start') }}
              </Button>
              <Button
                v-else
                variant="outline"
                size="sm"
                :disabled="center.busy.value || !localRelay?.managed"
                @click="center.localRelayAction('stop')"
              >
                {{ t('settings.localRelay.stop') }}
              </Button>
            </div>
          </div>
          <p v-if="localRelay?.running && !localRelay?.managed" class="mt-2 text-[11px] text-muted-foreground">
            {{ t('settings.localRelay.externalHint') }}
          </p>
          <p v-if="localRelay?.lastError" class="mt-2 text-[11px] text-rose-600">{{ localRelay.lastError }}</p>
        </div>

        <div class="rounded-lg border p-4 lg:col-span-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Globe class="h-3.5 w-3.5 text-muted-foreground" />
              <p class="text-xs font-medium">{{ t('settings.publicIngress') }}</p>
            </div>
            <span class="rounded-full border px-2.5 py-0.5 text-[11px]" :class="ingressTone">{{ ingressLabel }}</span>
          </div>

          <div class="mt-3 space-y-3">
            <div class="rounded-lg border bg-secondary/30 p-3">
              <div class="flex flex-wrap items-start justify-between gap-3">
                <div class="min-w-0">
                  <p class="inline-flex items-center gap-1.5 text-xs font-medium">
                    <Cloud class="h-3.5 w-3.5" />
                    Cloudflare Tunnel
                  </p>
                  <p class="mt-1 text-[11px] text-muted-foreground">{{ t('settings.cfDesc') }}</p>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                  <Button v-if="tunnelStale" size="sm" :disabled="center.busy.value" @click="renewTunnel">
                    {{ renewLabel }}
                  </Button>
                  <Button
                    v-else-if="tunnelActive"
                    variant="outline"
                    size="sm"
                    class="text-rose-600"
                    :disabled="center.busy.value"
                    @click="center.stopTunnel"
                  >
                    {{ t('settings.cf.stop') }}
                  </Button>
                </div>
              </div>

              <div class="mt-3 grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  class="rounded-lg border bg-background p-3 text-left transition hover:bg-secondary/40 disabled:opacity-60"
                  :disabled="center.busy.value || ingress?.state === 'starting'"
                  @click="pickQuick"
                >
                  <span class="block text-xs font-medium">
                    {{
                      ingress?.state === 'starting' && !pickingNamed
                        ? t('settings.cf.quickStarting')
                        : t('settings.cf.quickTitle')
                    }}
                  </span>
                  <span class="mt-1 block text-[11px] text-muted-foreground">{{ t('settings.cf.quickDesc') }}</span>
                </button>
                <button
                  type="button"
                  class="rounded-lg border p-3 text-left transition hover:bg-secondary/40"
                  :class="pickingNamed ? 'bg-secondary/40' : 'bg-background'"
                  @click="pickingNamed = !pickingNamed"
                >
                  <span class="block text-xs font-medium">{{ t('settings.cf.namedTitle') }}</span>
                  <span class="mt-1 block text-[11px] text-muted-foreground">{{ t('settings.cf.namedDesc') }}</span>
                </button>
              </div>

              <div v-if="pickingNamed" class="mt-2 rounded-lg border border-dashed p-3">
                <p class="text-[11px] text-muted-foreground">{{ t('settings.cf.namedHelp') }}</p>
                <div class="mt-2 space-y-1.5">
                  <p
                    class="flex items-start gap-1.5 text-[11px] leading-5"
                    :class="authReady ? 'text-emerald-600' : 'text-amber-600'"
                  >
                    <Check v-if="authReady" class="mt-1 h-3 w-3 shrink-0" />
                    <span>
                      {{
                        authReady
                          ? t('settings.cf.authReady')
                          : authPending
                            ? t('settings.cf.authPending')
                            : t('settings.cf.authNeeded')
                      }}
                    </span>
                  </p>
                  <div v-if="!authReady" class="flex flex-wrap items-center gap-2">
                    <Button
                      v-if="!authPending"
                      variant="outline"
                      size="sm"
                      :disabled="center.busy.value"
                      @click="beginAuth"
                    >
                      {{ t('settings.cf.authBtn') }}
                    </Button>
                    <a
                      v-if="authPending && authLink"
                      :href="authLink"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="text-[11px] underline underline-offset-2"
                    >
                      {{ t('settings.cf.authOpenLink') }}
                    </a>
                    <button
                      type="button"
                      class="text-[11px] underline underline-offset-2 disabled:opacity-60"
                      :disabled="authChecking"
                      @click="refreshAuth"
                    >
                      {{ authChecking ? t('settings.cf.authChecking') : t('settings.cf.authRecheck') }}
                    </button>
                  </div>
                </div>
                <p v-if="authLogin?.state === 'failed' && authLogin.error" class="mt-1 text-[11px] text-rose-600">
                  {{ authLogin.error }}
                </p>
                <div class="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input
                    v-model="namedHostname"
                    class="field mono min-w-0 flex-1 text-xs"
                    placeholder="mcp.example.com"
                  />
                  <Button size="sm" :disabled="center.busy.value || !namedHostname.trim()" @click="startNamed">
                    {{ authReady ? t('settings.cf.startNamed') : t('settings.cf.authAndStart') }}
                  </Button>
                </div>
              </div>

              <div v-if="tunnelActive" class="mt-3 space-y-2">
                <div class="flex items-start gap-2 rounded-md border bg-background p-2">
                  <div class="min-w-0 flex-1">
                    <code class="mono block break-all text-[11px]">{{ ingress?.publicOrigin }}</code>
                    <span class="mt-1 inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                      {{
                        tunnelNamed
                          ? t('settings.cf.namedBadge', { name: ingress?.tunnelName ?? '' })
                          : t('settings.cf.quickBadge')
                      }}
                    </span>
                  </div>
                  <div class="flex shrink-0 items-center gap-1">
                    <Button variant="outline" size="sm" :disabled="probing" @click="testIngress">
                      <Activity class="h-3 w-3" :class="probing ? 'animate-pulse' : ''" />
                      {{ probing ? t('probe.testing') : t('probe.test') }}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      @click="center.copyText(ingress?.publicOrigin ?? '', t('common.copiedDomain'))"
                    >
                      <Copy class="h-3 w-3" />
                    </Button>
                  </div>
                </div>
                <p
                  v-if="probeResult"
                  class="flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px]"
                  :class="
                    probeResult.ok
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-rose-200 bg-rose-50 text-rose-700'
                  "
                >
                  <CheckCircle2 v-if="probeResult.ok" class="h-3.5 w-3.5 shrink-0" />
                  <XCircle v-else class="h-3.5 w-3.5 shrink-0" />
                  <span class="break-all">
                    {{
                      probeResult.ok
                        ? t('probe.ok', { tools: probeResult.toolCount ?? 0, ms: probeResult.durationMs })
                        : t('probe.fail', { error: probeResult.error ?? 'Unknown error', ms: probeResult.durationMs })
                    }}
                  </span>
                </p>
              </div>

              <p
                v-if="ingress?.lastError"
                class="mt-2 text-[11px]"
                :class="ingress.state === 'error' ? 'text-rose-600' : 'text-amber-600'"
              >
                {{ ingress.lastError }}
              </p>
              <p v-else-if="ingress?.verifying" class="mt-2 text-[11px] text-muted-foreground">
                {{ t('settings.cf.verifying') }}
              </p>
              <p v-else-if="ingress?.version || ingress?.verifiedAt" class="mt-2 text-[10px] text-muted-foreground">
                <span v-if="ingress?.version">
                  cloudflared {{ ingress.version }}{{ ingress.binaryManaged ? t('settings.cf.autoDownloaded') : ''
                  }}{{ ingress?.protocol ? ` · ${ingress.protocol === 'http2' ? 'HTTP/2' : 'QUIC'}` : '' }}
                </span>
                <span v-if="ingress?.verifiedAt">{{
                  t('settings.cf.verifiedAt', { time: formatTime(ingress.verifiedAt) })
                }}</span>
              </p>
            </div>

            <div class="rounded-lg border border-dashed p-3">
              <p class="text-xs font-medium">{{ t('settings.customTitle') }}</p>
              <p class="mt-1 text-[11px] text-muted-foreground">{{ t('settings.customDesc') }}</p>
              <div class="mt-2 flex flex-col gap-2 sm:flex-row">
                <input
                  v-model="customOrigin"
                  class="field mono min-w-0 flex-1 text-xs"
                  placeholder="https://mcp.example.com"
                />
                <Button size="sm" :disabled="center.busy.value || !customOrigin.trim()" @click="saveCustom">{{
                  t('settings.customSave')
                }}</Button>
              </div>
              <label class="mt-2 flex items-start gap-2 text-[11px] text-muted-foreground">
                <input v-model="useAsRelay" type="checkbox" class="mt-0.5 h-3.5 w-3.5 rounded border" />
                <span>{{ t('settings.customUseAsRelay') }}</span>
              </label>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
              <p class="text-[11px] text-muted-foreground">{{ t('settings.clearIngressHint') }}</p>
              <Button
                variant="outline"
                size="sm"
                :disabled="center.busy.value || !ingress?.publicOrigin"
                @click="center.clearIngress"
              >
                {{ t('settings.clearIngress') }}
              </Button>
            </div>
          </div>
        </div>

        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('settings.relayUrlLabel') }}</span>
          <input v-model="relayUrlValue" class="field mono mt-2 text-xs" placeholder="http://127.0.0.1:8787" />
          <span class="mt-1.5 block text-[11px] text-muted-foreground">{{ t('settings.relayUrlHint') }}</span>
        </label>

        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('settings.channelLabel') }}</span>
          <div class="mt-2 flex gap-2">
            <input v-model="channelValue" class="field mono min-w-0 flex-1 text-xs" />
            <Button variant="outline" size="sm" @click="regenerate">
              <KeyRound class="h-3.5 w-3.5" />
              {{ t('settings.channelRegen') }}
            </Button>
            <Button variant="outline" size="sm" @click="rotateNow">{{ t('settings.channelRotate') }}</Button>
          </div>
          <span class="mt-1.5 block text-[11px] text-muted-foreground">
            {{ t('settings.channelHint') }}
            <button
              type="button"
              class="ml-1 underline underline-offset-2 hover:text-foreground"
              @click="emit('open-auth')"
            >
              前往「凭证与授权」管理 API Key / OAuth
            </button>
          </span>
        </label>

        <div class="flex items-center justify-between rounded-lg border px-4 py-3">
          <div>
            <p class="text-xs font-medium">{{ t('settings.autoConnect') }}</p>
            <p class="text-[11px] text-muted-foreground">{{ t('settings.autoConnectDesc') }}</p>
          </div>
          <Switch v-model="autoConnectValue" />
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <Button size="sm" @click="center.relayAction('connect')">
            <Plug class="h-3.5 w-3.5" />
            {{ t('settings.connect') }}
          </Button>
          <Button variant="outline" size="sm" @click="center.relayAction('reconnect')">{{
            t('settings.reconnect')
          }}</Button>
          <Button variant="outline" size="sm" class="text-rose-600" @click="center.relayAction('disconnect')">
            <Unplug class="h-3.5 w-3.5" />
            {{ t('settings.disconnect') }}
          </Button>
        </div>

        <div class="rounded-lg border border-dashed bg-secondary/20 lg:col-span-2">
          <button
            type="button"
            class="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-medium text-foreground"
            @click="showMultiNodeGuide = !showMultiNodeGuide"
          >
            <span>{{ t('settings.multiNodeTitle') }}</span>
            <component
              :is="showMultiNodeGuide ? ChevronDown : ChevronRight"
              class="h-3.5 w-3.5 text-muted-foreground"
            />
          </button>
          <div
            v-if="showMultiNodeGuide"
            class="space-y-3 border-t px-4 py-3 text-[11px] leading-relaxed text-muted-foreground"
          >
            <ol class="list-decimal space-y-1.5 pl-4">
              <li>{{ t('settings.multiNodeStep1') }}</li>
              <li>{{ t('settings.multiNodeStep2') }}</li>
              <li>{{ t('settings.multiNodeStep3') }}</li>
              <li>{{ t('settings.multiNodeStep4') }}</li>
            </ol>
            <div class="space-y-1.5 rounded-md border bg-background p-3">
              <div class="flex items-center justify-between gap-2">
                <code class="mono break-all text-[11px] text-foreground"
                  >{{ relayGuideOrigin }}/c/{{ relayGuideChannel }}/mcp/all</code
                >
                <Button
                  variant="outline"
                  size="sm"
                  class="h-6 px-2 text-[10px]"
                  @click="
                    center.copyText(`${relayGuideOrigin}/c/${relayGuideChannel}/mcp/all`, t('common.copiedAddress'))
                  "
                >
                  <Copy class="h-3 w-3" />
                </Button>
              </div>
              <div class="flex items-center justify-between gap-2">
                <code class="mono break-all text-[11px] text-foreground"
                  >{{ relayGuideOrigin }}/c/{{ relayGuideChannel }}/files/&lt;id&gt;</code
                >
                <Button
                  variant="outline"
                  size="sm"
                  class="h-6 px-2 text-[10px]"
                  @click="
                    center.copyText(`${relayGuideOrigin}/c/${relayGuideChannel}/files/`, t('common.copiedAddress'))
                  "
                >
                  <Copy class="h-3 w-3" />
                </Button>
              </div>
              <div class="flex items-center justify-between gap-2">
                <code class="mono break-all text-[11px] text-foreground"
                  >{{ relayGuideOrigin }}/c/{{ relayGuideChannel }}/api/v1/files</code
                >
                <Button
                  variant="outline"
                  size="sm"
                  class="h-6 px-2 text-[10px]"
                  @click="
                    center.copyText(
                      `${relayGuideOrigin}/c/${relayGuideChannel}/api/v1/files`,
                      t('common.copiedAddress')
                    )
                  "
                >
                  <Copy class="h-3 w-3" />
                </Button>
              </div>
            </div>
            <p>{{ t('settings.multiNodeHint') }}</p>
          </div>
        </div>
      </div>

      <div v-if="relay?.lastError" class="border-t bg-rose-50/60 px-5 py-3 text-xs text-rose-700">
        {{ relay.lastError }}
      </div>
      <div v-else-if="relay?.connectedAt" class="border-t px-5 py-3 text-xs text-muted-foreground">
        {{ t('settings.lastConnected', { time: formatTime(relay.connectedAt), count: relay.reconnects }) }}
      </div>
    </Card>

    <div class="flex items-center justify-between rounded-xl border bg-card px-4 py-3">
      <p class="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        <Check class="h-3.5 w-3.5 text-emerald-600" />
        {{ t('settings.saveHint') }}
      </p>
      <Button size="sm" :disabled="center.busy.value" @click="save">
        <Save class="h-3.5 w-3.5" />
        {{ t('settings.saveBtn') }}
      </Button>
    </div>
  </div>
</template>
