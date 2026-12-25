<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  AlertTriangle,
  Clock,
  Copy,
  Languages,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Square,
  Terminal,
  Wrench
} from 'lucide-vue-next'
import ResultsPopover from '@/components/tools/ResultsPopover.vue'
import ToolParamForm from '@/components/tools/ToolParamForm.vue'
import ToolResultViewer from '@/components/tools/ToolResultViewer.vue'
import { Button } from '@/components/ui/button'
import { Select, type SelectOption } from '@/components/ui/select'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { localizedServerName } from '@/lib/i18n-entities'
import { extractCallPayload, type ToolResultRecord } from '@/lib/tool-results'
import { createToolSearchIndex } from '@/lib/tool-search'
import type { CatalogTool } from '@/types'

const center = useCenter()
const { locale, t } = useI18n()
const TRANSLATE_STORAGE_KEY = 'mcp-center:tools-translate'
const servers = computed(() => center.servers.value)
const endpoints = computed(() => center.endpoints.value)
const approvalTimeoutSec = computed(() => Math.round((center.config.value?.approvalTimeoutMs ?? 120_000) / 1000))

const mode = ref<'server' | 'endpoint'>('server')
const serverId = ref('')
const endpointId = ref('')
const toolName = ref('')
const query = ref('')
const formError = ref('')
const running = ref(false)
const result = ref<Awaited<ReturnType<typeof center.callTool>> | null>(null)
const failure = ref('')
const elapsed = ref(0)
const history = ref<ToolResultRecord[]>([])
const endpointTools = ref<CatalogTool[]>([])
const loadingTools = ref(false)
const translateEnabled = ref(readTranslatePref())
const translating = ref(false)
const translatedTexts = ref<Record<string, string>>({})
const paramFormRef = ref<InstanceType<typeof ToolParamForm> | null>(null)

let timer: ReturnType<typeof setInterval> | undefined
let activeController: AbortController | null = null
let translateController: AbortController | null = null
let runSeq = 0
let toolsRequestSeq = 0
let translateSeq = 0
let nextRecordId = 0

function readTranslatePref(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(TRANSLATE_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

function writeTranslatePref(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(TRANSLATE_STORAGE_KEY, enabled ? '1' : '0')
    }
  } catch {
    // ignore storage errors
  }
}

function translationKey(raw: string): string {
  return `${locale.value}\0${raw.trim()}`
}

function translatedTextOf(raw: string | undefined): string | null {
  if (!translateEnabled.value) return null
  const trimmed = raw?.trim()
  if (!trimmed) return null
  const translated = translatedTexts.value[translationKey(trimmed)]
  if (!translated || translated.trim() === trimmed) return null
  return translated
}

function collectTranslatableTexts(list: readonly CatalogTool[]): string[] {
  const seen = new Set<string>()
  const missing: string[] = []
  const push = (raw: unknown) => {
    if (typeof raw !== 'string') return
    const trimmed = raw.trim()
    if (!trimmed || seen.has(trimmed)) return
    seen.add(trimmed)
    if (translatedTexts.value[translationKey(trimmed)] !== undefined) return
    missing.push(trimmed)
  }

  for (const tool of list) {
    push(tool.description)
    const props = (tool.inputSchema as { properties?: Record<string, { description?: unknown }> } | undefined)
      ?.properties
    if (props && typeof props === 'object') {
      for (const prop of Object.values(props)) {
        push(prop?.description)
      }
    }
  }
  return missing
}

async function translateCurrentTools(): Promise<void> {
  if (translateController) {
    translateController.abort()
    translateController = null
  }
  const seq = ++translateSeq
  if (!translateEnabled.value) {
    translating.value = false
    return
  }

  const missing = collectTranslatableTexts(tools.value)
  if (!missing.length) {
    translating.value = false
    return
  }

  const controller = new AbortController()
  translateController = controller
  translating.value = true
  const targetLang = locale.value
  let warned = false

  try {
    const batchSize = 80
    for (let offset = 0; offset < missing.length; offset += batchSize) {
      if (seq !== translateSeq || controller.signal.aborted) return
      const batch = missing.slice(offset, offset + batchSize)
      const res = await center.translateTools({ targetLang, texts: batch }, { signal: controller.signal })
      if (seq !== translateSeq || controller.signal.aborted) return
      if (res.ok && Array.isArray(res.translations)) {
        const next = { ...translatedTexts.value }
        for (let i = 0; i < batch.length; i += 1) {
          const translated = res.translations[i]
          if (typeof translated === 'string' && translated.trim()) {
            next[`${targetLang}\0${batch[i]!}`] = translated.trim()
          }
        }
        translatedTexts.value = next
      } else if (!warned) {
        warned = true
        center.showToast(t('tools.translate.failed'))
        break
      }
    }
  } catch {
    if (seq === translateSeq && !controller.signal.aborted && !warned) {
      center.showToast(t('tools.translate.failed'))
    }
  } finally {
    if (seq === translateSeq) {
      translateController = null
      translating.value = false
    }
  }
}

function toggleTranslate(): void {
  translateEnabled.value = !translateEnabled.value
  writeTranslatePref(translateEnabled.value)
}

const activeServers = computed(() => servers.value.filter((item) => item.enabled))
const activeEndpoints = computed(() => endpoints.value.filter((item) => item.enabled))

const serverSelectOptions = computed<SelectOption[]>(() =>
  servers.value.map((item) => ({
    value: item.id,
    label: `${localizedServerName(item)} · ${item.id}${item.enabled ? '' : t('tools.disabledSuffix')}`,
    disabled: !item.enabled
  }))
)

const endpointSelectOptions = computed<SelectOption[]>(() =>
  endpoints.value.map((item) => {
    const labelName = item.kind !== 'group' ? localizedServerName({ id: item.id, name: item.name }) : item.name
    return {
      value: item.id,
      label: `${labelName} · ${item.id}${item.kind === 'group' ? t('tools.groupSuffix') : ''}${item.enabled ? '' : t('tools.disabledSuffix')}`,
      disabled: !item.enabled
    }
  })
)

const serverTools = computed<CatalogTool[]>(() => {
  const entry = servers.value.find((item) => item.id === serverId.value)
  return (entry?.capabilities?.tools ?? []).map((tool) => ({
    serverId: entry?.id ?? '',
    serverName: entry?.name ?? '',
    tool: tool.name,
    qualified: `${entry?.id ?? ''}__${tool.name}`,
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {})
  }))
})

const tools = computed(() => (mode.value === 'server' ? serverTools.value : endpointTools.value))

const searchIndex = computed(() => {
  void translateEnabled.value
  void locale.value
  void translatedTexts.value
  return createToolSearchIndex(tools.value, translatedTextOf)
})

const filtered = computed(() => searchIndex.value.search(query.value))
const current = computed(() => tools.value.find((tool) => tool.qualified === toolName.value))
const activeCount = computed(() => activeServers.value.length)
const waitingLong = computed(() => running.value && elapsed.value > 1500)
const apiBase = computed(() => center.status.value?.localApi ?? window.location.origin)

watch(
  [() => activeServers.value, () => activeEndpoints.value, mode],
  () => {
    if (mode.value === 'server' && !servers.value.some((item) => item.id === serverId.value)) {
      serverId.value = activeServers.value[0]?.id ?? servers.value[0]?.id ?? ''
    }
    if (mode.value === 'endpoint' && !endpoints.value.some((item) => item.id === endpointId.value)) {
      endpointId.value = activeEndpoints.value[0]?.id ?? endpoints.value[0]?.id ?? ''
    }
  },
  { immediate: true }
)

async function loadEndpointTools(id: string): Promise<void> {
  const seq = ++toolsRequestSeq
  loadingTools.value = true
  formError.value = ''
  try {
    const payload = await center.endpointTools(id)
    if (seq !== toolsRequestSeq) return
    endpointTools.value = payload.tools
    if (!tools.value.some((item) => item.qualified === toolName.value)) selectTool(tools.value[0])
  } catch (cause) {
    if (seq !== toolsRequestSeq) return
    endpointTools.value = []
    const message = cause instanceof Error ? cause.message : String(cause)
    selectTool(undefined, { preserveError: true })
    formError.value = message
  } finally {
    if (seq === toolsRequestSeq) loadingTools.value = false
  }
}

async function refreshAll(): Promise<void> {
  await Promise.all([center.refreshServers(), center.refresh(true)])
  if (mode.value === 'endpoint' && endpointId.value) {
    await loadEndpointTools(endpointId.value)
  }
}

watch(
  () => [mode.value, serverId.value, endpointId.value],
  async () => {
    endpointTools.value = []
    if (mode.value === 'endpoint' && endpointId.value) {
      await loadEndpointTools(endpointId.value)
      return
    }
    toolsRequestSeq += 1
    loadingTools.value = false
    if (!tools.value.some((item) => item.qualified === toolName.value)) selectTool(tools.value[0])
  },
  { immediate: true }
)

watch(tools, (list) => {
  if (!list.some((item) => item.qualified === toolName.value)) {
    selectTool(list[0], { preserveError: Boolean(formError.value && list.length === 0) })
  }
})

watch(
  [() => translateEnabled.value, () => locale.value, tools],
  () => {
    void translateCurrentTools()
  },
  { immediate: true }
)

function stopRunning(showAbandoned = true): void {
  runSeq += 1
  if (activeController) {
    activeController.abort()
    activeController = null
  }
  if (timer) {
    clearInterval(timer)
    timer = undefined
  }
  running.value = false
  if (showAbandoned) failure.value = t('tools.abandoned')
}

function selectTool(tool: CatalogTool | undefined, options?: { preserveError?: boolean }): void {
  const nextName = tool?.qualified ?? ''
  if (running.value && nextName !== toolName.value) {
    stopRunning(false)
  }
  toolName.value = nextName
  result.value = null
  failure.value = ''
  if (!options?.preserveError) formError.value = ''
}

async function run(): Promise<void> {
  if (running.value || !current.value || !paramFormRef.value) return
  const collected = paramFormRef.value.collectArgs()
  formError.value = collected.error
  if (!collected.args) return

  const args = collected.args
  const target =
    mode.value === 'endpoint'
      ? { endpoint: endpointId.value, tool: current.value.qualified }
      : { server: serverId.value, tool: current.value.tool }

  const seq = ++runSeq
  const controller = new AbortController()
  activeController = controller
  running.value = true
  result.value = null
  failure.value = ''
  elapsed.value = 0
  const startedAt = Date.now()
  if (timer) clearInterval(timer)
  timer = setInterval(() => (elapsed.value = Date.now() - startedAt), 200)

  try {
    const response = await center.callTool({ ...target, arguments: args }, { signal: controller.signal })
    if (seq !== runSeq) return
    result.value = response
    const payload = extractCallPayload(response.result)
    history.value.unshift({
      id: ++nextRecordId,
      at: new Date().toLocaleTimeString(),
      target: target.endpoint ? `/mcp/${target.endpoint}` : (target.server ?? ''),
      tool: target.tool,
      args: JSON.stringify(args),
      ok: response.ok,
      durationMs: response.durationMs,
      text: payload.text,
      data: payload.data,
      rawResult: response.result
    })
    history.value = history.value.slice(0, 12)
  } catch (cause) {
    if (seq !== runSeq || controller.signal.aborted) return
    failure.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (seq === runSeq) {
      activeController = null
      running.value = false
      if (timer) {
        clearInterval(timer)
        timer = undefined
      }
      elapsed.value = Date.now() - startedAt
    }
  }
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

const curl = computed(() => {
  const base = apiBase.value
  const body: Record<string, unknown> =
    mode.value === 'endpoint'
      ? { endpoint: endpointId.value, tool: current.value?.qualified ?? toolName.value }
      : { server: serverId.value, tool: current.value?.tool ?? '' }
  body.arguments = paramFormRef.value?.previewArgs() ?? {}
  return [
    `curl -s -X POST ${shellSingleQuote(`${base}/api/tools/call`)} \\`,
    `  -H 'content-type: application/json' -H 'x-mcp-center: 1' \\`,
    `  -d ${shellSingleQuote(JSON.stringify(body))}`
  ].join('\n')
})

function reuse(item: ToolResultRecord): void {
  const found = tools.value.find((tool) => tool.qualified === item.tool || tool.tool === item.tool)
  if (found) selectTool(found)
  void nextTick(() => {
    paramFormRef.value?.applyExternalArgs(item.args)
  })
}

function clearHistory(): void {
  history.value = []
}

function switchMode(next: 'server' | 'endpoint'): void {
  if (mode.value === next) return
  mode.value = next
  selectTool(undefined)
}

onMounted(() => void center.refreshServers())

onUnmounted(() => {
  stopRunning(false)
  if (translateController) {
    translateController.abort()
    translateController = null
  }
})
</script>

<template>
  <div class="space-y-4">
    <div class="rounded-xl border bg-card">
      <div class="flex flex-wrap items-center gap-2 border-b p-3">
        <div class="flex gap-1 rounded-lg border p-1">
          <button
            type="button"
            class="rounded-md px-2.5 py-1 text-xs transition-colors"
            :class="
              mode === 'server' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'
            "
            @click="switchMode('server')"
          >
            {{ t('tools.mode.server') }}
          </button>
          <button
            type="button"
            class="rounded-md px-2.5 py-1 text-xs transition-colors"
            :class="
              mode === 'endpoint' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'
            "
            @click="switchMode('endpoint')"
          >
            {{ t('tools.mode.endpoint') }}
          </button>
        </div>

        <Select
          v-if="mode === 'server'"
          v-model="serverId"
          :options="serverSelectOptions"
          :placeholder="t('tools.selectServer')"
          class="w-56"
        />

        <Select
          v-else
          v-model="endpointId"
          :options="endpointSelectOptions"
          :placeholder="t('tools.selectEndpoint')"
          class="w-56"
        />

        <span class="text-[11px] text-muted-foreground">
          {{ mode === 'server' ? t('tools.hint.server') : t('tools.hint.endpoint') }}
        </span>

        <div class="ml-auto flex items-center gap-2">
          <span v-if="mode === 'server' && !activeCount" class="text-[11px] text-rose-600">{{
            t('tools.noActiveServers')
          }}</span>
          <span v-if="mode === 'endpoint' && !activeEndpoints.length" class="text-[11px] text-rose-600">
            {{ t('tools.noActiveEndpoints') }}
          </span>
          <Button
            :variant="translateEnabled ? 'default' : 'outline'"
            size="sm"
            :title="t('tools.translate.tooltip')"
            :aria-pressed="translateEnabled"
            @click="toggleTranslate"
          >
            <Loader2 v-if="translating" class="h-3.5 w-3.5 animate-spin" />
            <Languages v-else class="h-3.5 w-3.5" />
            {{ translating ? t('tools.translate.translating') : t('tools.translate.toggle') }}
          </Button>
          <ResultsPopover :records="history" @reuse="reuse" @clear="clearHistory" />
          <Button variant="outline" size="sm" :disabled="loadingTools" @click="refreshAll">
            <RefreshCw class="h-3.5 w-3.5" :class="loadingTools ? 'animate-spin' : ''" />
            {{ t('common.refresh') }}
          </Button>
        </div>
      </div>

      <div class="grid lg:grid-cols-[300px_minmax(0,1fr)]">
        <div class="border-b lg:border-r lg:border-b-0">
          <div class="flex items-center gap-2 border-b px-3 py-2">
            <Search class="h-3.5 w-3.5 text-muted-foreground" />
            <input
              v-model="query"
              class="w-full bg-transparent text-xs outline-none"
              :placeholder="t('tools.searchPlaceholder')"
            />
            <span class="shrink-0 text-[10px] text-muted-foreground">{{ filtered.length }}</span>
          </div>
          <div class="max-h-60 overflow-y-auto p-1.5 lg:max-h-[520px]">
            <button
              v-for="tool in filtered"
              :key="tool.qualified"
              type="button"
              class="flex w-full flex-col items-start gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors"
              :class="
                tool.qualified === toolName
                  ? 'bg-primary/10 text-foreground'
                  : 'text-muted-foreground hover:bg-secondary'
              "
              @click="selectTool(tool)"
            >
              <span class="mono text-[11px] font-medium">{{ mode === 'endpoint' ? tool.qualified : tool.tool }}</span>
              <span
                v-if="tool.description"
                class="line-clamp-2 text-[10px] leading-relaxed"
                :title="tool.description"
                >{{ translatedTextOf(tool.description) ?? tool.description }}</span
              >
            </button>
            <p v-if="!filtered.length" class="px-2.5 py-3 text-[11px] text-muted-foreground">
              {{ loadingTools ? t('tools.loadingList') : t('tools.emptyList') }}
            </p>
          </div>
        </div>

        <div class="min-w-0 p-4">
          <template v-if="current">
            <ToolParamForm
              ref="paramFormRef"
              :tool="current"
              :translate-text="translatedTextOf"
              @error="formError = $event"
            />

            <p v-if="formError" class="mt-2 flex items-start gap-1.5 text-[11px] text-rose-600">
              <AlertTriangle class="mt-0.5 h-3 w-3 shrink-0" />{{ formError }}
            </p>

            <div class="mt-3 flex flex-wrap items-center gap-2">
              <Button size="sm" :disabled="running" :aria-label="t('tools.run')" @click="run">
                <Play class="h-3.5 w-3.5" />
                {{ running ? t('tools.running') : t('tools.run') }}
              </Button>
              <span v-if="running" class="flex items-center gap-1 text-[11px] text-muted-foreground">
                <Clock class="h-3 w-3" />{{ (elapsed / 1000).toFixed(1) }}s
              </span>
              <span v-if="waitingLong" class="text-[11px] text-amber-700">{{
                t('tools.waitingApproval', { sec: approvalTimeoutSec })
              }}</span>
              <Button v-if="waitingLong" variant="outline" size="sm" @click="stopRunning(true)">
                <Square class="h-3 w-3" />
                {{ t('tools.stopWaiting') }}
              </Button>
            </div>

            <div v-if="failure" class="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-[11px] text-rose-700">
              {{ failure }}
            </div>

            <ToolResultViewer v-if="result" :result="result" :api-base="apiBase" class="mt-3" />

            <div class="mt-4 rounded-lg border border-dashed p-3">
              <div class="flex items-center justify-between gap-2">
                <p class="flex items-center gap-1.5 text-[11px] font-medium">
                  <Terminal class="h-3.5 w-3.5" />
                  {{ t('tools.httpTitle') }}
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-6 px-1.5 text-[10px]"
                  @click="center.copyText(curl, t('common.copiedCommand'))"
                >
                  <Copy class="h-3 w-3" />{{ t('common.copy') }}
                </Button>
              </div>
              <pre
                class="mono mt-2 overflow-x-auto whitespace-pre-wrap break-all text-[10px] leading-relaxed text-muted-foreground"
                >{{ curl }}</pre>
            </div>
          </template>

          <p v-else class="py-10 text-center text-xs text-muted-foreground">{{ t('tools.selectPrompt') }}</p>
        </div>
      </div>
    </div>

    <p class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
      <Wrench class="h-3.5 w-3.5" />
      {{ t('tools.footerNote') }}
    </p>
  </div>
</template>
