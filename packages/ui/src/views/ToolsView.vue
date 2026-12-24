<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  FileUp,
  FolderOpen,
  Image as ImageIcon,
  Languages,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Square,
  Terminal,
  Wrench,
  X
} from 'lucide-vue-next'
import ResultsPopover from '@/components/tools/ResultsPopover.vue'
import { Button } from '@/components/ui/button'
import { Select, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { localizedServerName } from '@/lib/i18n-entities'
import { extractCallPayload, type ToolResultRecord } from '@/lib/tool-results'
import { createToolSearchIndex } from '@/lib/tool-search'
import { getDesktopBridge, type CatalogTool } from '@/types'

interface Base64FieldMeta {
  fileName: string
  mimeType: string
  byteSize: number
  previewUrl?: string
  rawBase64: string
  dataUri: string
  asDataUri: boolean
  manualMode: boolean
}

interface Field {
  name: string
  kind: 'string' | 'number' | 'boolean' | 'enum' | 'json'
  inputHint: 'none' | 'file' | 'directory' | 'base64'
  accept?: string
  required: boolean
  description: string
  options: string[]
  text: string | number
  flag: boolean
  base64Meta?: Base64FieldMeta
}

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
const editor = ref<'form' | 'json'>('form')
const argsText = ref('{}')
const fields = ref<Field[]>([])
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

function enumOptionsOf(options: string[]): SelectOption[] {
  return [{ value: '', label: t('tools.omitOption') }, ...options.map((option) => ({ value: option, label: option }))]
}

const optionalBooleanOptions = computed<SelectOption[]>(() => [
  { value: '', label: t('tools.omitOption') },
  { value: 'true', label: 'true' },
  { value: 'false', label: 'false' }
])

const serverTools = computed<CatalogTool[]>(() => {
  const entry = servers.value.find((item) => item.id === serverId.value)
  return (entry?.capabilities?.tools ?? []).map((tool) => ({
    serverId: entry?.id ?? '',
    serverName: entry?.name ?? '',
    tool: tool.name,
    qualified: `${entry?.id ?? ''}__${tool.name}`,
    description: tool.description,
    inputSchema: tool.inputSchema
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
  fields.value = fieldsFrom(tool?.inputSchema)
  editor.value = 'form'
  argsText.value = '{}'
}

const desktopBridge = computed(() => getDesktopBridge())
const canPickFile = computed(() => typeof desktopBridge.value?.pickFile === 'function')
const canPickDir = computed(() => typeof desktopBridge.value?.pickDirectory === 'function')
const dragOverField = ref<string | null>(null)
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

function detectInputHint(
  name: string,
  prop: Record<string, any>,
  kind: Field['kind']
): { inputHint: Field['inputHint']; accept?: string } {
  if (kind !== 'string') return { inputHint: 'none' }
  const desc = String(prop.description ?? '')
  if (/base64|datauri|data_uri/i.test(name) || prop.contentEncoding === 'base64') {
    const isPdf = /pdf/i.test(name) || /pdf/i.test(desc)
    const isImage = /image|img|photo|picture|图片|截图|二维码|条码/i.test(`${name} ${desc}`)
    return {
      inputHint: 'base64',
      accept: isPdf && !isImage ? '.pdf,application/pdf' : isImage ? 'image/*' : 'image/*,.pdf'
    }
  }
  if (
    /^(dir|outputdir|folder|directory|cwd|rootdir|workdir|workspace)$/i.test(name) ||
    (/(目录|folder|directory)/i.test(desc) && !/(文件或目录|file or dir)/i.test(desc))
  ) {
    return { inputHint: 'directory' }
  }
  if (
    /^(file|filepath|path|dest|source|src|target|image|imagepath|pdf|document|doc)$/i.test(name) ||
    /(文件路径|图片路径|源图片|源文档|PDF 文件|file path)/i.test(desc)
  ) {
    return { inputHint: 'file' }
  }
  return { inputHint: 'none' }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function fieldsFrom(input: Record<string, unknown> | undefined): Field[] {
  const shape = (input ?? {}) as { properties?: Record<string, any>; required?: string[] }
  const required = new Set(shape.required ?? [])
  return Object.entries(shape.properties ?? {}).map(([name, raw]) => {
    const prop = (raw ?? {}) as Record<string, any>
    const options = Array.isArray(prop.enum) ? prop.enum.map((item: unknown) => String(item)) : []
    const kind: Field['kind'] = options.length
      ? 'enum'
      : prop.type === 'boolean'
        ? 'boolean'
        : prop.type === 'number' || prop.type === 'integer'
          ? 'number'
          : prop.type === 'array' || prop.type === 'object'
            ? 'json'
            : 'string'
    const isRequired = required.has(name)
    const defaultBool = typeof prop.default === 'boolean' ? prop.default : undefined
    const { inputHint, accept } = detectInputHint(name, prop, kind)
    return {
      name,
      kind,
      inputHint,
      accept,
      required: isRequired,
      description: String(prop.description ?? ''),
      options,
      text: kind === 'boolean' ? (defaultBool === undefined ? '' : String(defaultBool)) : '',
      flag: kind === 'boolean' ? (defaultBool ?? false) : false
    }
  })
}

async function pickPathForField(field: Field): Promise<void> {
  const bridge = desktopBridge.value
  if (!bridge) return
  const currentVal = String(field.text ?? '').trim() || undefined
  try {
    const picked =
      field.inputHint === 'directory'
        ? await bridge.pickDirectory?.(currentVal)
        : await bridge.pickFile?.({ defaultPath: currentVal })
    if (picked) field.text = picked
  } catch {
    // ignore cancelled/failed dialog
  }
}

function applyFileToBase64Field(field: Field, file: File): void {
  if (file.size > MAX_UPLOAD_BYTES) {
    formError.value = t('tools.base64.tooLarge')
    return
  }
  formError.value = ''
  const reader = new FileReader()
  reader.onload = () => {
    const dataUri = typeof reader.result === 'string' ? reader.result : ''
    const commaIdx = dataUri.indexOf(',')
    if (!dataUri || commaIdx < 0) return
    const rawBase64 = dataUri.slice(commaIdx + 1)
    const mimeType = file.type || /^data:([^;,]+)/i.exec(dataUri)?.[1] || 'application/octet-stream'
    const asDataUri = field.base64Meta?.asDataUri ?? true
    field.base64Meta = {
      fileName: file.name || `clipboard.${mimeType.split('/')[1] || 'png'}`,
      mimeType,
      byteSize: file.size,
      previewUrl: mimeType.startsWith('image/') ? dataUri : undefined,
      rawBase64,
      dataUri,
      asDataUri,
      manualMode: false
    }
    field.text = asDataUri ? dataUri : rawBase64

    const mimeField = fields.value.find((f) => /^mime_?type$/i.test(f.name))
    if (mimeField && !String(mimeField.text ?? '').trim()) {
      mimeField.text = mimeType
    }
  }
  reader.readAsDataURL(file)
}

function onBase64FileChange(field: Field, event: Event): void {
  const inputEl = event.target as HTMLInputElement | null
  const file = inputEl?.files?.[0]
  if (file) applyFileToBase64Field(field, file)
  if (inputEl) inputEl.value = ''
}

function onBase64Drop(field: Field, event: DragEvent): void {
  dragOverField.value = null
  const file = event.dataTransfer?.files?.[0]
  if (file) applyFileToBase64Field(field, file)
}

function onBase64Paste(field: Field, event: ClipboardEvent): void {
  const items = event.clipboardData?.items
  if (!items) return
  for (const item of Array.from(items)) {
    if (item.kind === 'file') {
      const file = item.getAsFile()
      if (file) {
        event.preventDefault()
        applyFileToBase64Field(field, file)
        return
      }
    }
  }
}

function toggleBase64DataUri(field: Field): void {
  if (!field.base64Meta) return
  field.base64Meta.asDataUri = !field.base64Meta.asDataUri
  field.text = field.base64Meta.asDataUri ? field.base64Meta.dataUri : field.base64Meta.rawBase64
}

function clearBase64Field(field: Field): void {
  field.base64Meta = undefined
  field.text = ''
}

function collectArgs(): { args: Record<string, unknown> | null; error: string } {
  if (editor.value === 'json') {
    const text = argsText.value.trim() || '{}'
    try {
      const parsed = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { args: null, error: t('tools.err.jsonObject') }
      }
      return { args: parsed as Record<string, unknown>, error: '' }
    } catch (cause) {
      return {
        args: null,
        error: t('tools.err.jsonParse', { error: cause instanceof Error ? cause.message : String(cause) })
      }
    }
  }

  const args: Record<string, unknown> = {}
  for (const field of fields.value) {
    if (field.kind === 'boolean') {
      if (field.required) {
        args[field.name] = field.flag
      } else if (field.text === 'true' || field.text === 'false') {
        args[field.name] = field.text === 'true'
      }
      continue
    }
    const raw = String(field.text ?? '').trim()
    if (!raw) {
      if (field.required) return { args: null, error: t('tools.err.required', { name: field.name }) }
      continue
    }
    if (field.kind === 'number') {
      const value = Number(raw)
      if (!Number.isFinite(value)) return { args: null, error: t('tools.err.number', { name: field.name }) }
      args[field.name] = value
      continue
    }
    if (field.kind === 'json') {
      try {
        args[field.name] = JSON.parse(raw)
      } catch {
        return { args: null, error: t('tools.err.validJson', { name: field.name }) }
      }
      continue
    }
    args[field.name] = raw
  }
  return { args, error: '' }
}

function buildArgs(): Record<string, unknown> | null {
  const { args, error } = collectArgs()
  formError.value = error
  return args
}

async function run(): Promise<void> {
  if (running.value || !current.value) return
  const args = buildArgs()
  if (!args) return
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

function redactLongBase64(value: unknown): unknown {
  if (typeof value === 'string') {
    if (value.length > 512 && (/^data:[^;]+;base64,/i.test(value) || /^[A-Za-z0-9+/=_-]{512,}$/.test(value))) {
      return `<base64: ${formatBytes(Math.floor((value.length * 3) / 4))}>`
    }
    return value
  }
  if (Array.isArray(value)) return value.map(redactLongBase64)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactLongBase64(v)
    }
    return out
  }
  return value
}

function previewArgs(): Record<string, unknown> {
  return (redactLongBase64(collectArgs().args ?? {}) as Record<string, unknown>) ?? {}
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

const curl = computed(() => {
  const base = center.status.value?.localApi ?? window.location.origin
  const body: Record<string, unknown> =
    mode.value === 'endpoint'
      ? { endpoint: endpointId.value, tool: current.value?.qualified ?? toolName.value }
      : { server: serverId.value, tool: current.value?.tool ?? '' }
  body.arguments = previewArgs()
  return [
    `curl -s -X POST ${shellSingleQuote(`${base}/api/tools/call`)} \\`,
    `  -H 'content-type: application/json' -H 'x-mcp-center: 1' \\`,
    `  -d ${shellSingleQuote(JSON.stringify(body))}`
  ].join('\n')
})

const contents = computed(() => result.value?.result.content ?? [])

function extractInlineImageUri(text: string | undefined): string | null {
  if (!text) return null
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    if (typeof parsed?.dataUri === 'string' && parsed.dataUri.startsWith('data:image/')) {
      return parsed.dataUri
    }
    if (
      typeof parsed?.base64 === 'string' &&
      typeof parsed?.mimeType === 'string' &&
      parsed.mimeType.startsWith('image/')
    ) {
      return `data:${parsed.mimeType};base64,${parsed.base64}`
    }
  } catch {
    // not json
  }
  return null
}

function pretty(text: string): string {
  try {
    return JSON.stringify(redactLongBase64(JSON.parse(text)), null, 2)
  } catch {
    return text
  }
}

function reuse(item: ToolResultRecord): void {
  const found = tools.value.find((tool) => tool.qualified === item.tool || tool.tool === item.tool)
  if (found) selectTool(found)
  editor.value = 'json'
  argsText.value = item.args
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
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0">
                <p class="mono text-xs font-medium">{{ current.qualified }}</p>
                <template v-if="current.description">
                  <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                    {{ translatedTextOf(current.description) ?? current.description }}
                  </p>
                  <p
                    v-if="translatedTextOf(current.description)"
                    class="mt-0.5 text-[10px] leading-relaxed text-muted-foreground/70"
                  >
                    {{ current.description }}
                  </p>
                </template>
              </div>
              <div class="flex gap-1 rounded-lg border p-1">
                <button
                  type="button"
                  class="rounded-md px-2 py-0.5 text-[11px] transition-colors"
                  :class="
                    editor === 'form'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:bg-secondary'
                  "
                  @click="editor = 'form'"
                >
                  {{ t('tools.editor.form') }}
                </button>
                <button
                  type="button"
                  class="rounded-md px-2 py-0.5 text-[11px] transition-colors"
                  :class="
                    editor === 'json'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:bg-secondary'
                  "
                  @click="editor = 'json'"
                >
                  {{ t('tools.editor.json') }}
                </button>
              </div>
            </div>

            <div v-if="editor === 'form'" class="mt-3 space-y-2.5">
              <div v-if="!fields.length" class="rounded-lg border border-dashed p-3 text-[11px] text-muted-foreground">
                {{ t('tools.noArgs') }}
              </div>
              <label v-for="field in fields" :key="field.name" class="block">
                <span class="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                  <span class="mono text-foreground">{{ field.name }}</span>
                  <span class="text-[10px]">{{ field.required ? t('common.required') : t('common.optional') }}</span>
                  <span class="text-[10px] uppercase tracking-wide">{{
                    field.kind === 'json' ? 'array/object' : field.kind
                  }}</span>
                </span>
                <template v-if="field.description">
                  <span class="mt-0.5 block text-[10px] text-muted-foreground">
                    {{ translatedTextOf(field.description) ?? field.description }}
                  </span>
                  <span v-if="translatedTextOf(field.description)" class="block text-[10px] text-muted-foreground/65">
                    {{ field.description }}
                  </span>
                </template>
                <Switch v-if="field.kind === 'boolean' && field.required" v-model="field.flag" class="mt-1.5" />
                <Select
                  v-else-if="field.kind === 'boolean'"
                  :model-value="String(field.text)"
                  :options="optionalBooleanOptions"
                  class="mt-1.5"
                  @update:model-value="field.text = $event ?? ''"
                />
                <Select
                  v-else-if="field.kind === 'enum'"
                  :model-value="String(field.text)"
                  :options="enumOptionsOf(field.options)"
                  class="mt-1.5"
                  @update:model-value="field.text = $event ?? ''"
                />
                <div
                  v-else-if="field.kind === 'string' && field.inputHint === 'base64'"
                  class="mt-1.5 space-y-1.5"
                  @dragover.prevent="dragOverField = field.name"
                  @dragleave="dragOverField = null"
                  @drop.prevent="onBase64Drop(field, $event)"
                  @paste="onBase64Paste(field, $event)"
                >
                  <div
                    v-if="field.base64Meta && !field.base64Meta.manualMode"
                    class="flex items-center gap-2.5 rounded-lg border bg-secondary/40 p-2"
                  >
                    <img
                      v-if="field.base64Meta.previewUrl"
                      :src="field.base64Meta.previewUrl"
                      :alt="field.base64Meta.fileName"
                      class="h-12 w-12 shrink-0 rounded border bg-background object-contain"
                    />
                    <div
                      v-else
                      class="flex h-12 w-12 shrink-0 items-center justify-center rounded border bg-background text-muted-foreground"
                    >
                      <ImageIcon class="h-5 w-5" />
                    </div>
                    <div class="min-w-0 flex-1 text-[11px]">
                      <p class="truncate font-medium text-foreground">{{ field.base64Meta.fileName }}</p>
                      <p class="text-[10px] text-muted-foreground">
                        {{ field.base64Meta.mimeType }} · {{ formatBytes(field.base64Meta.byteSize) }}
                      </p>
                    </div>
                    <div class="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        class="h-6 px-2 text-[10px]"
                        @click.prevent="toggleBase64DataUri(field)"
                      >
                        {{ field.base64Meta.asDataUri ? t('tools.base64.dataUri') : t('tools.base64.raw') }}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        class="h-6 px-1.5 text-[10px]"
                        @click.prevent="field.base64Meta.manualMode = true"
                      >
                        {{ t('tools.base64.manual') }}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        class="h-6 w-6 p-0"
                        @click.prevent="clearBase64Field(field)"
                      >
                        <X class="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                  <div
                    v-else
                    tabindex="0"
                    class="rounded-lg border border-dashed p-2.5 transition-colors focus:border-primary focus:outline-none"
                    :class="dragOverField === field.name ? 'border-primary bg-primary/5' : 'bg-secondary/20'"
                  >
                    <div class="flex flex-wrap items-center gap-2">
                      <label
                        class="inline-flex cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 text-[11px] font-medium hover:bg-secondary"
                      >
                        <FileUp class="h-3.5 w-3.5" />
                        {{ t('tools.base64.upload') }}
                        <input
                          type="file"
                          class="hidden"
                          :accept="field.accept"
                          @change="onBase64FileChange(field, $event)"
                        />
                      </label>
                      <span class="text-[10px] text-muted-foreground">{{ t('tools.base64.dropHint') }}</span>
                      <Button
                        v-if="field.base64Meta"
                        type="button"
                        variant="ghost"
                        size="sm"
                        class="ml-auto h-6 px-1.5 text-[10px]"
                        @click.prevent="field.base64Meta.manualMode = false"
                      >
                        {{ t('tools.base64.cardMode') }}
                      </Button>
                    </div>
                    <input
                      v-model="field.text"
                      class="field mono mt-2 text-xs"
                      :placeholder="field.required ? t('common.required') : t('tools.placeholderOptional')"
                    />
                  </div>
                </div>
                <div
                  v-else-if="
                    field.kind === 'string' &&
                    ((field.inputHint === 'file' && canPickFile) || (field.inputHint === 'directory' && canPickDir))
                  "
                  class="mt-1.5 flex items-center gap-1.5"
                >
                  <input
                    v-model="field.text"
                    class="field mono flex-1 text-xs"
                    :placeholder="field.required ? t('common.required') : t('tools.placeholderOptional')"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    class="shrink-0"
                    @click.prevent="pickPathForField(field)"
                  >
                    <FolderOpen class="h-3.5 w-3.5" />
                    {{ field.inputHint === 'directory' ? t('tools.pickDir') : t('tools.pickFile') }}
                  </Button>
                </div>
                <input
                  v-else-if="field.kind === 'string'"
                  v-model="field.text"
                  class="field mt-1.5 text-xs"
                  :placeholder="field.required ? t('common.required') : t('tools.placeholderOptional')"
                />
                <input
                  v-else-if="field.kind === 'number'"
                  v-model="field.text"
                  type="number"
                  class="field mono mt-1.5 text-xs"
                  :placeholder="field.required ? t('common.required') : t('tools.placeholderOptional')"
                />
                <textarea
                  v-else
                  v-model="field.text"
                  class="field mono mt-1.5 h-20 text-xs"
                  placeholder='[1, 2] / {"k": "v"}'
                  spellcheck="false"
                />
              </label>
            </div>

            <div v-else class="mt-3">
              <textarea
                v-model="argsText"
                class="field mono h-40 text-xs"
                placeholder='{"path": "apps"}'
                spellcheck="false"
              />
            </div>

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

            <div v-if="result" class="mt-3 overflow-hidden rounded-lg border">
              <div
                class="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-[11px]"
                :class="result.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'"
              >
                <component :is="result.ok ? Check : AlertTriangle" class="h-3.5 w-3.5" />
                <span class="font-medium">{{ result.ok ? t('tools.result.ok') : t('tools.result.err') }}</span>
                <span class="text-[10px] opacity-80">{{ result.durationMs }} ms</span>
                <span class="mono ml-auto text-[10px] opacity-80">
                  {{ result.target.endpoint ? `/mcp/${result.target.endpoint}` : result.target.qualified }}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-6 px-1.5 text-[10px]"
                  @click="center.copyText(JSON.stringify(result.result, null, 2), t('common.copiedResult'))"
                >
                  <Copy class="h-3 w-3" />{{ t('common.copy') }}
                </Button>
              </div>
              <div class="space-y-2 p-3">
                <div v-for="(item, index) in contents" :key="index" class="space-y-2">
                  <template v-if="item.type === 'text'">
                    <img
                      v-if="extractInlineImageUri(item.text)"
                      :src="extractInlineImageUri(item.text) ?? ''"
                      alt="result preview"
                      class="max-h-64 rounded border bg-secondary/30 object-contain"
                    />
                    <pre
                      class="mono max-h-72 overflow-auto whitespace-pre-wrap break-all rounded bg-secondary/50 p-2.5 text-[11px] leading-relaxed"
                      >{{ pretty(item.text ?? '') }}</pre>
                  </template>
                  <img
                    v-else-if="item.type === 'image' && item.data"
                    :src="`data:${item.mimeType || 'image/png'};base64,${item.data}`"
                    alt="tool image result"
                    class="max-h-72 rounded border bg-secondary/30 object-contain"
                  />
                  <p v-else class="rounded bg-secondary/50 p-2.5 text-[11px] text-muted-foreground">
                    {{
                      t('tools.result.nonText', {
                        type: item.type,
                        mime: item.mimeType ? ` (${item.mimeType})` : ''
                      })
                    }}
                  </p>
                </div>
                <p v-if="!contents.length" class="text-[11px] text-muted-foreground">
                  {{ t('tools.result.noContent') }}
                </p>
                <details v-if="result.result.structuredContent" class="text-[11px]">
                  <summary class="cursor-pointer text-muted-foreground">structuredContent</summary>
                  <pre class="mono mt-1 max-h-48 overflow-auto rounded bg-secondary/50 p-2 text-[10px]">{{
                    JSON.stringify(result.result.structuredContent, null, 2)
                  }}</pre>
                </details>
              </div>
            </div>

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
