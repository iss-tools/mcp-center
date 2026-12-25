<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Activity, CheckCircle2, Copy, Globe, Monitor, Terminal, XCircle } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { Select, type SelectOption } from '@/components/ui/select'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { addressesFor, relayBase, relayState } from '@/lib/addresses'
import type { McpProbeResult } from '@/lib/api'
import { localizedServerName } from '@/lib/i18n-entities'

const props = defineProps<{ open: boolean; endpointId?: string }>()
const emit = defineEmits<{ close: [] }>()

const center = useCenter()
const { t } = useI18n()

type Mode = 'stdio' | 'http' | 'web'
const mode = ref<Mode>('stdio')
const selected = ref('')
const probing = ref(false)
const probeResult = ref<McpProbeResult | null>(null)

watch([selected, mode, () => props.open], () => {
  probeResult.value = null
})

async function runProbe(target: 'local' | 'relay'): Promise<void> {
  if (probing.value) return
  probing.value = true
  probeResult.value = null
  try {
    probeResult.value = await center.testMcpEndpoint({
      mode: target,
      endpointId: selected.value || undefined
    })
  } finally {
    probing.value = false
  }
}

const options = computed(() =>
  [...center.endpoints.value].sort((a, b) => {
    if (a.id === 'all' && b.id !== 'all') return -1
    if (b.id === 'all' && a.id !== 'all') return 1
    if (a.kind !== b.kind) return a.kind === 'mcp' ? -1 : 1
    return a.id.localeCompare(b.id)
  })
)

const endpointSelectOptions = computed<SelectOption[]>(() =>
  options.value.length
    ? options.value.map((item) => {
        const displayName = item.kind !== 'group' ? localizedServerName({ id: item.id, name: item.name }) : item.name
        return {
          value: item.id,
          label: `${displayName} · /mcp/${item.id}${item.kind === 'group' ? ` · ${t('nav.groups')}` : ''}${item.enabled ? '' : ` · ${t('common.disabled')}`}`
        }
      })
    : [{ value: '', label: t('guide.noMcps'), disabled: true }]
)

const current = computed(() => options.value.find((item) => item.id === selected.value))
const runtime = computed(() => center.status.value ?? undefined)
const addresses = computed(() => addressesFor(runtime.value, selected.value))
const relay = computed(() => relayBase(runtime.value))
const leg = computed(() => relayState(runtime.value))

function defaultEndpointId(): string {
  return (
    options.value.find((item) => item.id === 'all' && item.enabled)?.id ??
    options.value.find((item) => item.id === 'all')?.id ??
    options.value.find((item) => item.enabled)?.id ??
    options.value[0]?.id ??
    ''
  )
}

watch(
  [() => props.open, () => props.endpointId, options],
  ([open, wanted], [prevOpen]) => {
    if (!open) return
    if (wanted && options.value.some((item) => item.id === wanted)) {
      selected.value = wanted
      return
    }
    if (!prevOpen || !selected.value || !options.value.some((item) => item.id === selected.value)) {
      selected.value = defaultEndpointId()
    }
  },
  { immediate: true }
)

const key = computed(() => selected.value || 'center')

const stdioConfig = computed(() =>
  JSON.stringify(
    {
      mcpServers: {
        [key.value]: {
          command: 'mcp-center',
          args: [`--endpoint=${selected.value}`, '--workspace=/path/to/your/project', '--no-control', '--no-relay']
        }
      }
    },
    null,
    2
  )
)

const httpConfig = computed(() =>
  JSON.stringify(
    {
      mcpServers: {
        [key.value]: {
          type: 'http',
          url: addresses.value.local,
          headers: { Authorization: 'Bearer <API_KEY>' }
        }
      }
    },
    null,
    2
  )
)

const webUrl = computed(() => addresses.value.relay)

const curl = computed(
  () =>
    `curl -s -X POST '${addresses.value.local}' \\\n` +
    `  -H 'content-type: application/json' \\\n` +
    `  -H 'accept: application/json, text/event-stream' \\\n` +
    `  -H 'authorization: Bearer <API_KEY>' \\\n` +
    `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`
)

const tabs = computed<{ key: Mode; label: string; hint: string; icon: typeof Monitor }[]>(() => [
  { key: 'stdio', label: t('guide.tab.stdio'), hint: t('guide.tab.stdioHint'), icon: Monitor },
  { key: 'http', label: t('guide.tab.http'), hint: t('guide.tab.httpHint'), icon: Terminal },
  { key: 'web', label: t('guide.tab.web'), hint: t('guide.tab.webHint'), icon: Globe }
])
</script>

<template>
  <Modal :open="open" :title="t('guide.title')" :description="t('guide.desc')" width="xl" @close="emit('close')">
    <div class="rounded-lg border bg-secondary/40 p-3">
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
        <span class="shrink-0 text-xs font-medium">{{ t('guide.endpoint') }}</span>
        <Select
          v-model="selected"
          :options="endpointSelectOptions"
          class="mono sm:max-w-md"
          :placeholder="t('guide.selectEndpoint')"
        />
        <span class="text-[11px] text-muted-foreground">{{ t('guide.endpointHint') }}</span>
      </div>
      <p class="mt-2 text-[11px] text-muted-foreground">
        推荐使用中心出口 <code class="mono rounded bg-background px-1">/mcp/all</code>，并在「连接与 API →
        凭证与授权」中按凭证配置可访问出口与工具权限。
      </p>
    </div>

    <div class="mt-4 flex gap-1 rounded-lg border p-1">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        type="button"
        class="flex flex-1 flex-col items-center gap-0.5 rounded-md px-2 py-2 text-xs transition-colors sm:px-3"
        :class="mode === tab.key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'"
        @click="mode = tab.key"
      >
        <span class="flex items-center gap-1.5 whitespace-nowrap font-medium">
          <component :is="tab.icon" class="h-3.5 w-3.5 shrink-0" />
          {{ tab.label }}
        </span>
        <span
          class="hidden text-[10px] sm:block"
          :class="mode === tab.key ? 'text-primary-foreground/70' : 'text-muted-foreground'"
        >
          {{ tab.hint }}
        </span>
      </button>
    </div>

    <div
      v-if="current && !current.enabled"
      class="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-800"
    >
      {{ t('guide.disabledWarn') }}
    </div>

    <section v-if="mode === 'stdio'" class="mt-4 space-y-4">
      <div class="flex items-start justify-between gap-3">
        <p class="text-xs leading-relaxed text-muted-foreground">{{ t('guide.stdio.desc') }}</p>
        <Button
          variant="ghost"
          size="sm"
          class="shrink-0"
          @click="center.copyText(stdioConfig, t('common.copiedConfig'))"
        >
          <Copy class="h-3.5 w-3.5" />
          {{ t('common.copy') }}
        </Button>
      </div>

      <pre class="mono overflow-x-auto rounded-lg bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100">{{
        stdioConfig
      }}</pre>

      <div class="divide-y rounded-lg border">
        <div class="flex flex-col gap-0.5 p-2.5 sm:flex-row sm:items-baseline sm:gap-3">
          <p class="shrink-0 text-[11px] font-medium sm:w-28">Claude Desktop</p>
          <p class="mono break-all text-[10px] leading-relaxed text-muted-foreground">
            ~/Library/Application Support/Claude/claude_desktop_config.json
          </p>
        </div>
        <div class="flex flex-col gap-0.5 p-2.5 sm:flex-row sm:items-baseline sm:gap-3">
          <p class="shrink-0 text-[11px] font-medium sm:w-28">Cursor</p>
          <p class="mono break-all text-[10px] leading-relaxed text-muted-foreground">~/.cursor/mcp.json</p>
        </div>
        <div class="flex flex-col gap-0.5 p-2.5 sm:flex-row sm:items-baseline sm:gap-3">
          <p class="shrink-0 text-[11px] font-medium sm:w-28">VS Code</p>
          <p class="mono break-all text-[10px] leading-relaxed text-muted-foreground">.vscode/mcp.json</p>
        </div>
      </div>
    </section>

    <section v-else-if="mode === 'http'" class="mt-4 space-y-4">
      <div class="flex items-start justify-between gap-3">
        <p class="text-xs leading-relaxed text-muted-foreground">{{ t('guide.http.desc') }}</p>
        <Button
          variant="ghost"
          size="sm"
          class="shrink-0"
          @click="center.copyText(httpConfig, t('common.copiedConfig'))"
        >
          <Copy class="h-3.5 w-3.5" />
          {{ t('common.copy') }}
        </Button>
      </div>

      <pre class="mono overflow-x-auto rounded-lg bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100">{{
        httpConfig
      }}</pre>

      <div class="rounded-lg border p-3">
        <div class="flex items-center justify-between gap-2">
          <p class="text-xs font-medium">{{ t('guide.http.selfCheck') }}</p>
          <div class="flex items-center gap-1">
            <Button variant="outline" size="sm" :disabled="probing || !selected" @click="runProbe('local')">
              <Activity class="h-3.5 w-3.5" :class="probing ? 'animate-pulse' : ''" />
              {{ probing ? t('probe.testing') : t('probe.test') }}
            </Button>
            <Button variant="ghost" size="sm" @click="center.copyText(curl, t('common.copiedCommand'))">
              <Copy class="h-3.5 w-3.5" />
              {{ t('common.copy') }}
            </Button>
          </div>
        </div>
        <p
          v-if="probeResult"
          class="mt-2 flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px]"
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
        <pre class="mono mt-2 overflow-x-auto rounded bg-secondary/60 p-2.5 text-[10px] leading-relaxed">{{
          curl
        }}</pre>
      </div>
    </section>

    <section v-else class="mt-4 space-y-4">
      <p class="text-xs leading-relaxed text-muted-foreground">{{ t('guide.web.desc') }}</p>

      <div
        v-if="leg !== 'public' && !webUrl"
        class="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] leading-relaxed text-amber-800"
      >
        {{ t('overview.noPublicEndpoint') }}
      </div>

      <div v-if="webUrl" class="rounded-lg border p-3">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="text-xs font-medium">{{ t('guide.web.urlTitle') }}</p>
            <p class="mt-1 text-[10px] text-muted-foreground">
              {{ relay?.public ? t('guide.web.urlPublic') : t('guide.web.urlLocal') }}
            </p>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <Button variant="outline" size="sm" :disabled="probing" @click="runProbe('relay')">
              <Activity class="h-3.5 w-3.5" :class="probing ? 'animate-pulse' : ''" />
              {{ probing ? t('probe.testing') : t('probe.test') }}
            </Button>
            <Button variant="ghost" size="sm" @click="center.copyText(webUrl, t('common.copiedAddress'))">
              <Copy class="h-3.5 w-3.5" />
              {{ t('common.copy') }}
            </Button>
          </div>
        </div>
        <pre
          class="mono mt-2 overflow-x-auto whitespace-pre-wrap break-all rounded bg-secondary/60 p-2.5 text-[11px] leading-relaxed"
          >{{ webUrl }}</pre>
        <p class="mt-2 text-[10px] text-muted-foreground">
          中继/公网接入统一复用 API Key 或 OAuth 2.1 鉴权，请在客户端请求头中附带
          <code class="mono rounded bg-secondary px-1">Authorization: Bearer &lt;API_KEY&gt;</code>
          或 <code class="mono rounded bg-secondary px-1">X-API-Key</code>。
        </p>
        <p
          v-if="probeResult"
          class="mt-2 flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px]"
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
    </section>

    <template #footer>
      <p class="text-[11px] text-muted-foreground">{{ t('guide.footer') }}</p>
      <Button variant="outline" size="sm" @click="emit('close')">{{ t('common.close') }}</Button>
    </template>
  </Modal>
</template>
