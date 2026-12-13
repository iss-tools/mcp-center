<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, reactive, ref, watch } from 'vue'
import {
  AlertTriangle,
  BookOpen,
  Boxes,
  ClipboardPaste,
  Copy,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  Trash2
} from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Modal } from '@/components/ui/modal'
import { UiSelect, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { addressesFor, relayBase, relayHint } from '@/lib/addresses'
import { confirmDelete } from '@/lib/confirm'
import { localizedServerDesc, localizedServerName } from '@/lib/i18n-entities'
import { parseMcpConfig, toMcpServersConfig, toRegistrationConfig, type ImportedMcp } from '@/lib/mcp-import'
import type { ServerEntry, ServerPrompt, ServerResource, ServerToolDetail, ServerTransport } from '@/types'

const AccessGuide = defineAsyncComponent(() => import('@/components/AccessGuide.vue'))

const center = useCenter()
const { t } = useI18n()
const servers = center.servers
const status = computed(() => center.status.value ?? undefined)
const defaultMcpTimeoutSec = computed(() => Math.round((center.state.value?.config.mcpTimeoutMs ?? 120_000) / 1000))

const ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/

const readyCount = computed(() => servers.value.filter((item) => item.state?.status === 'ready').length)
const enabledCount = computed(() => servers.value.filter((item) => isActive(item)).length)

function statusText(value?: string): string {
  if (value === 'connecting') return t('common.status.connecting')
  if (value === 'ready') return t('common.status.ready')
  if (value === 'error') return t('common.status.error')
  if (value === 'disabled') return t('common.status.disabled')
  return t('common.status.idle')
}

function isActive(entry: ServerEntry): boolean {
  return entry.enabled && entry.expose
}

function statusTone(statusValue?: string): string {
  if (statusValue === 'ready') return 'bg-emerald-50 text-emerald-700 border-emerald-200'
  if (statusValue === 'connecting') return 'bg-amber-50 text-amber-700 border-amber-200'
  if (statusValue === 'error') return 'bg-rose-50 text-rose-700 border-rose-200'
  return 'bg-slate-50 text-slate-600 border-slate-200'
}

function transportTone(transport: ServerTransport): string {
  if (transport === 'builtin') return 'bg-indigo-50 text-indigo-700 border-indigo-200'
  if (transport === 'stdio') return 'bg-sky-50 text-sky-700 border-sky-200'
  return 'bg-teal-50 text-teal-700 border-teal-200'
}

function transportLabel(transport: ServerTransport): string {
  if (transport === 'builtin') return t('common.builtin')
  return transport
}

function sourceOf(entry: ServerEntry): string {
  if (entry.transport === 'builtin') return t('mcps.builtinSource')
  if (entry.transport === 'stdio') return [entry.command, ...(entry.args ?? [])].filter(Boolean).join(' ')
  return entry.url ?? ''
}

function visibleTags(entry: ServerEntry): string[] {
  return (entry.tags ?? []).filter((tag) => tag !== 'builtin')
}

const relayPublic = computed(() => Boolean(relayBase(status.value)?.public))
const relayHintText = computed(() => relayHint(status.value))

const serverRows = computed(() =>
  servers.value.map((entry) => {
    const addrs = addressesFor(status.value, entry.id)
    return {
      entry,
      active: isActive(entry),
      source: sourceOf(entry),
      tags: visibleTags(entry),
      localUrl: addrs.local,
      relayUrl: addrs.relay
    }
  })
)

async function copy(value: string, label: string): Promise<void> {
  await center.copyText(value, label)
}

const notice = ref('')
const busy = ref('')

function fail(cause: unknown, fallback: string): void {
  notice.value = cause instanceof Error ? cause.message : fallback
}

async function toggle(entry: ServerEntry, value: boolean): Promise<void> {
  busy.value = entry.id
  notice.value = ''
  try {
    await center.updateServer(entry.id, { enabled: value, expose: value })
  } catch (cause) {
    fail(cause, String(cause))
  } finally {
    busy.value = ''
  }
}

async function refreshOne(entry: ServerEntry): Promise<void> {
  busy.value = entry.id
  notice.value = ''
  try {
    await center.refreshServer(entry.id)
  } catch (cause) {
    fail(cause, String(cause))
  } finally {
    busy.value = ''
  }
}

async function remove(entry: ServerEntry): Promise<void> {
  const ok = confirmDelete(`MCP ${entry.name}`, `/mcp/${entry.id}`)
  if (!ok) return
  busy.value = entry.id
  notice.value = ''
  try {
    await center.removeServer(entry.id)
    if (detailId.value === entry.id) detailOpen.value = false
  } catch (cause) {
    fail(cause, String(cause))
  } finally {
    busy.value = ''
  }
}

interface EditableImportRow extends ImportedMcp {
  _key: number
}

let nextImportRowKey = 1

const formOpen = ref(false)
const guideOpen = ref(false)
const addMode = ref<'json' | 'manual'>('json')
const editingId = ref('')
const importText = ref('')
const rows = ref<EditableImportRow[]>([])
const formNotice = ref('')
const saving = ref(false)

const parsed = computed(() => parseMcpConfig(importText.value))

watch(parsed, (result) => {
  rows.value = result.mcps.map((item) => ({ ...item, _key: nextImportRowKey++ }))
})

function editable(entry: ServerEntry): boolean {
  return entry.transport !== 'builtin'
}

const SAMPLE = `{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"]
    },
    "weather": {
      "type": "http",
      "url": "https://mcp.example.com/weather"
    }
  }
}`

interface ManualDraft {
  id: string
  name: string
  description: string
  transport: ServerTransport
  command: string
  argsText: string
  cwd: string
  envText: string
  url: string
  headersText: string
  timeoutSec: string
  enabled: boolean
}

const emptyManual = (): ManualDraft => ({
  id: '',
  name: '',
  description: '',
  transport: 'stdio',
  command: '',
  argsText: '',
  cwd: '',
  envText: '',
  url: '',
  headersText: '',
  timeoutSec: '',
  enabled: true
})

const transportOptions = computed<SelectOption<ServerTransport>[]>(() => [
  { value: 'stdio', label: t('mcps.form.transportStdio') },
  { value: 'http', label: t('mcps.form.transportHttp') },
  { value: 'sse', label: 'sse' }
])

const manual = reactive<ManualDraft>(emptyManual())
const idTouched = ref(false)

function openAdd(): void {
  Object.assign(manual, emptyManual())
  idTouched.value = false
  editingId.value = ''
  addMode.value = 'json'
  importText.value = ''
  rows.value = []
  formNotice.value = ''
  formOpen.value = true
}

function openEdit(entry: ServerEntry): void {
  if (!editable(entry)) return
  Object.assign(manual, {
    id: entry.id,
    name: entry.name,
    description: entry.description ?? '',
    transport: entry.transport,
    command: entry.command ?? '',
    argsText: (entry.args ?? []).join('\n'),
    cwd: entry.cwd ?? '',
    envText: entry.env ? JSON.stringify(entry.env, null, 2) : '',
    url: entry.url ?? '',
    headersText: entry.headers ? JSON.stringify(entry.headers, null, 2) : '',
    timeoutSec: entry.timeoutMs !== undefined ? String(Math.round(entry.timeoutMs / 1000)) : '',
    enabled: isActive(entry)
  })
  idTouched.value = true
  editingId.value = entry.id
  addMode.value = 'json'
  importText.value = toRegistrationConfig(entry)
  formNotice.value = ''
  detailOpen.value = false
  formOpen.value = true
}

function suggestId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  return ID_PATTERN.test(slug) ? slug : ''
}

watch(
  () => manual.name,
  (name) => {
    if (!editingId.value && !idTouched.value) manual.id = suggestId(name)
  }
)

function parseMap(text: string, label: string): Record<string, string> | undefined {
  if (!text.trim()) return undefined
  const parsedValue = JSON.parse(text) as unknown
  if (!parsedValue || typeof parsedValue !== 'object' || Array.isArray(parsedValue)) {
    throw new Error(t('mcps.err.jsonObject', { label }))
  }
  return Object.fromEntries(Object.entries(parsedValue).map(([key, value]) => [key, String(value)]))
}

async function submitImport(): Promise<void> {
  formNotice.value = ''
  if (rows.value.length === 0) {
    formNotice.value = t('mcps.err.emptyImport')
    return
  }
  const ids = new Set<string>()
  for (const row of rows.value) {
    const id = row.id.trim()
    if (!ID_PATTERN.test(id)) {
      formNotice.value = t('mcps.err.invalidId', { name: row.name || id })
      return
    }
    if (ids.has(id)) {
      formNotice.value = t('mcps.err.duplicateId', { id })
      return
    }
    ids.add(id)
  }

  saving.value = true
  try {
    await center.importServers(
      rows.value.map((row) => ({
        id: row.id.trim(),
        name: row.name || row.id,
        ...(row.description ? { description: row.description } : {}),
        transport: row.transport,
        command: row.command,
        args: row.args,
        env: row.env,
        cwd: row.cwd,
        url: row.url,
        headers: row.headers,
        ...(row.timeoutMs ? { timeoutMs: row.timeoutMs } : {})
      }))
    )
    formOpen.value = false
  } catch (cause) {
    fail(cause, String(cause))
    formNotice.value = notice.value
  } finally {
    saving.value = false
  }
}

function payloadFromRow(row: ImportedMcp): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    name: row.name || row.id,
    description: row.description ?? '',
    transport: row.transport,
    timeoutMs: row.timeoutMs ?? null
  }
  if (row.transport === 'stdio') {
    payload.command = row.command
    payload.args = row.args ?? []
    payload.env = row.env ?? {}
    payload.cwd = row.cwd ?? ''
  } else {
    payload.url = row.url
    payload.headers = row.headers ?? {}
  }
  return payload
}

async function save(id: string, payload: Record<string, unknown>): Promise<void> {
  saving.value = true
  try {
    await center.updateServer(id, payload)
    center.showToast(t('mcps.toast.saved', { id }))
    formOpen.value = false
  } catch (cause) {
    formNotice.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = false
  }
}

async function submitEditJson(): Promise<void> {
  formNotice.value = ''
  if (parsed.value.problems.length) {
    formNotice.value = parsed.value.problems[0]
    return
  }
  if (parsed.value.mcps.length !== 1) {
    formNotice.value = parsed.value.mcps.length === 0 ? t('mcps.err.emptyEdit') : t('mcps.err.singleEdit')
    return
  }
  await save(editingId.value, payloadFromRow(parsed.value.mcps[0]))
}

async function submitManual(): Promise<void> {
  formNotice.value = ''
  const payload: Record<string, unknown> = {
    name: manual.name.trim() || manual.id.trim(),
    description: manual.description.trim(),
    enabled: manual.enabled,
    expose: manual.enabled
  }
  const timeoutText = String(manual.timeoutSec ?? '').trim()
  if (timeoutText) {
    const sec = Number(timeoutText)
    if (!Number.isFinite(sec) || sec < 1 || sec > 600) {
      formNotice.value = t('mcps.err.timeout')
      return
    }
    payload.timeoutMs = Math.round(sec * 1000)
  } else if (editingId.value) {
    payload.timeoutMs = null
  }

  try {
    payload.transport = manual.transport
    if (manual.transport === 'stdio') {
      if (!manual.command.trim()) {
        formNotice.value = t('mcps.err.needCommand')
        return
      }
      payload.command = manual.command.trim()
      payload.args = manual.argsText
        .split('\n')
        .map((item) => item.trim())
        .filter(Boolean)
      payload.cwd = manual.cwd.trim()
      const env = parseMap(manual.envText, t('mcps.form.env'))
      payload.env = env ?? {}
    } else {
      if (!manual.url.trim()) {
        formNotice.value = t('mcps.err.needUrl')
        return
      }
      payload.url = manual.url.trim()
      const headers = parseMap(manual.headersText, t('mcps.form.headers'))
      payload.headers = headers ?? {}
    }
  } catch (cause) {
    formNotice.value = cause instanceof Error ? cause.message : String(cause)
    return
  }

  if (editingId.value) {
    await save(editingId.value, payload)
    return
  }

  saving.value = true
  try {
    const id = manual.id.trim()
    if (id) {
      if (!ID_PATTERN.test(id)) {
        formNotice.value = t('mcps.err.idRule')
        return
      }
      payload.id = id
    }
    await center.addServer(payload)
    formOpen.value = false
  } catch (cause) {
    formNotice.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = false
  }
}

const detailId = ref('')
const detailOpen = ref(false)
const detailTab = ref<'set' | 'tools' | 'resources' | 'prompts'>('set')

const detail = computed(() => servers.value.find((item) => item.id === detailId.value))
const detailTools = computed<ServerToolDetail[]>(() => {
  const list = detail.value?.capabilities?.tools ?? []
  if (list.length) return list
  return (detail.value?.toolNames ?? []).map((name) => ({ name, description: '', inputSchema: {} }))
})
const detailResources = computed<ServerResource[]>(() => detail.value?.capabilities?.resources ?? [])
const detailPrompts = computed<ServerPrompt[]>(() => detail.value?.capabilities?.prompts ?? [])

const tabs = computed(() => [
  { key: 'set' as const, label: t('mcps.detail.tab.set'), count: detailTools.value.length },
  { key: 'tools' as const, label: t('mcps.detail.tab.tools'), count: detailTools.value.length },
  { key: 'resources' as const, label: t('mcps.detail.tab.resources'), count: detailResources.value.length },
  { key: 'prompts' as const, label: t('mcps.detail.tab.prompts'), count: detailPrompts.value.length }
])

function openDetail(entry: ServerEntry): void {
  detailId.value = entry.id
  detailTab.value = 'set'
  detailOpen.value = true
}

const detailAddresses = computed(() =>
  detail.value ? addressesFor(status.value, detail.value.id) : { local: '', relay: '', public: false }
)

const detailSnippet = computed(() =>
  detail.value ? toMcpServersConfig(detail.value, detailAddresses.value.relay || detailAddresses.value.local) : ''
)

function schemaOf(tool: ServerToolDetail): string {
  const schema = tool.inputSchema as { properties?: Record<string, unknown> } | undefined
  if (!schema?.properties || Object.keys(schema.properties).length === 0) return ''
  return JSON.stringify(tool.inputSchema, null, 2)
}

function requiredOf(tool: ServerToolDetail): string[] {
  const schema = tool.inputSchema as { required?: unknown } | undefined
  return Array.isArray(schema?.required) ? schema.required.map(String) : []
}

onMounted(() => void center.refreshServers())
</script>

<template>
  <div class="space-y-6">
    <Card class="overflow-hidden">
      <div class="flex flex-col gap-4 border-b p-5 lg:flex-row lg:items-center lg:justify-between">
        <div class="flex gap-4">
          <div
            class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border bg-indigo-50 text-indigo-600"
          >
            <Boxes class="h-5 w-5" />
          </div>
          <div class="min-w-0">
            <h2 class="text-base font-semibold">{{ t('mcps.title') }}</h2>
            <p class="mt-1 max-w-2xl text-sm text-muted-foreground">{{ t('mcps.desc') }}</p>
            <p class="mt-2 text-xs text-muted-foreground">
              {{ t('mcps.summary', { total: servers.length, enabled: enabledCount, ready: readyCount }) }}
            </p>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <Button variant="outline" size="sm" @click="guideOpen = true">
            <BookOpen class="h-3.5 w-3.5" />
            {{ t('nav.guide') }}
          </Button>
          <Button variant="outline" size="sm" @click="center.refreshServers()">
            <RefreshCw class="h-3.5 w-3.5" />
            {{ t('common.refresh') }}
          </Button>
          <Button size="sm" @click="openAdd">
            <Plus class="h-3.5 w-3.5" />
            {{ t('mcps.add') }}
          </Button>
        </div>
      </div>

      <div v-if="notice" class="border-b bg-rose-50 px-5 py-3 text-xs text-rose-700">{{ notice }}</div>

      <div v-if="!servers.length" class="p-10 text-center text-sm text-muted-foreground">{{ t('mcps.empty') }}</div>

      <div v-else class="divide-y">
        <div
          v-for="{ entry, active, source, tags, localUrl, relayUrl } in serverRows"
          :key="entry.id"
          class="grid gap-4 p-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start"
        >
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-semibold">{{ localizedServerName(entry) }}</span>
              <span class="mono rounded-full border px-2 py-0.5 text-[10px]" :class="transportTone(entry.transport)">
                {{ transportLabel(entry.transport) }}
              </span>
              <span class="mono text-[10px] text-muted-foreground">{{ entry.id }}</span>
              <span class="rounded-full border px-2 py-0.5 text-[10px]" :class="statusTone(entry.state?.status)">
                {{ statusText(entry.state?.status) }}
              </span>
              <span class="text-[10px] text-muted-foreground">{{
                t('mcps.toolCount', { count: entry.endpoint?.toolCount ?? 0 })
              }}</span>
            </div>
            <p class="mono mt-2 truncate text-xs text-muted-foreground" :title="source">
              {{ source }}
            </p>
            <p v-if="localizedServerDesc(entry)" class="mt-1 line-clamp-2 text-xs text-muted-foreground">
              {{ localizedServerDesc(entry) }}
            </p>
            <p v-if="entry.state?.lastError" class="mt-1 line-clamp-2 text-xs text-rose-600">
              {{ entry.state.lastError }}
            </p>
            <div v-if="tags.length" class="mt-2 flex flex-wrap gap-1">
              <span
                v-for="tag in tags"
                :key="tag"
                class="rounded-full bg-secondary px-2 py-0.5 text-[10px] text-muted-foreground"
                >{{ tag }}</span
              >
            </div>

            <div class="mt-3 max-w-2xl space-y-1.5">
              <div class="flex items-center gap-1.5">
                <span class="w-9 shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">{{
                  t('common.local')
                }}</span>
                <code class="mono max-w-full truncate rounded bg-secondary/60 px-2 py-1 text-[11px]">
                  {{ localUrl }}
                </code>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-6 w-6 shrink-0 p-0 text-muted-foreground"
                  :title="t('mcps.copyLocal')"
                  @click="copy(localUrl, t('common.copiedLocalUrl'))"
                >
                  <Copy class="h-3 w-3" />
                </Button>
              </div>
              <div v-if="relayUrl" class="flex items-center gap-1.5">
                <span class="w-9 shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">
                  {{ relayPublic ? t('common.public') : t('common.relay') }}
                </span>
                <code
                  class="mono min-w-0 flex-1 truncate rounded bg-secondary/60 px-2 py-1 text-[11px]"
                  :class="active ? '' : 'text-muted-foreground line-through'"
                  :title="relayUrl"
                >
                  {{ relayUrl }}
                </code>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-6 w-6 shrink-0 p-0 text-muted-foreground"
                  :title="relayPublic ? t('mcps.copyPublic') : t('mcps.copyRelay')"
                  :disabled="!active"
                  @click="copy(relayUrl, t('common.copiedRelayUrl'))"
                >
                  <Copy class="h-3 w-3" />
                </Button>
              </div>
              <p class="pl-[42px] text-[11px] text-muted-foreground">
                {{ active ? (relayUrl ? t('mcps.anyUrlHint') : relayHintText) : t('mcps.disabledUrlHint') }}
              </p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2 lg:justify-end">
            <label class="mr-1 flex items-center gap-2 text-xs">
              <Switch
                :model-value="active"
                :disabled="busy === entry.id"
                @update:model-value="(value: boolean) => toggle(entry, value)"
              />
              <span>{{ active ? t('common.enabled') : t('common.disabled') }}</span>
            </label>
            <Button variant="outline" size="sm" @click="openDetail(entry)">
              <Info class="h-3.5 w-3.5" />
              {{ t('common.detail') }}
            </Button>
            <Button
              v-if="editable(entry)"
              variant="outline"
              size="sm"
              :title="t('mcps.editTooltip')"
              @click="openEdit(entry)"
            >
              <Pencil class="h-3.5 w-3.5" />
              {{ t('common.edit') }}
            </Button>
            <Button
              variant="outline"
              size="sm"
              class="h-8 w-8 p-0"
              :title="t('mcps.refreshTooltip')"
              :disabled="busy === entry.id"
              @click="refreshOne(entry)"
            >
              <RefreshCw class="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              class="h-8 w-8 p-0 text-muted-foreground hover:text-rose-600"
              :title="t('mcps.deleteTooltip')"
              :disabled="busy === entry.id"
              @click="remove(entry)"
            >
              <Trash2 class="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </Card>

    <Modal
      :open="formOpen"
      :title="editingId ? t('mcps.modal.editTitle', { id: editingId }) : t('mcps.modal.addTitle')"
      :description="editingId ? t('mcps.modal.editDesc') : t('mcps.modal.addDesc')"
      width="lg"
      @close="formOpen = false"
    >
      <div class="mb-4 flex gap-1 rounded-lg border p-1">
        <button
          type="button"
          class="flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors"
          :class="
            addMode === 'json' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'
          "
          @click="addMode = 'json'"
        >
          <ClipboardPaste class="h-3.5 w-3.5" />
          {{ t('mcps.mode.json') }}
        </button>
        <button
          type="button"
          class="flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors"
          :class="
            addMode === 'manual' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'
          "
          @click="addMode = 'manual'"
        >
          <Pencil class="h-3.5 w-3.5" />
          {{ t('mcps.mode.manual') }}
        </button>
      </div>

      <template v-if="addMode === 'json'">
        <textarea v-model="importText" class="field mono h-52 text-xs" :placeholder="SAMPLE" spellcheck="false" />

        <div v-if="parsed.problems.length" class="mt-3 space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p
            v-for="problem in parsed.problems"
            :key="problem"
            class="flex items-start gap-1.5 text-[11px] text-amber-800"
          >
            <AlertTriangle class="mt-0.5 h-3 w-3 shrink-0" />
            {{ problem }}
          </p>
        </div>

        <div v-if="rows.length" class="mt-3">
          <p class="text-xs font-medium text-muted-foreground">
            {{
              editingId
                ? t('mcps.json.editPreview', { id: editingId })
                : t('mcps.json.addPreview', { count: rows.length })
            }}
          </p>
          <div class="mt-2 divide-y rounded-lg border">
            <div
              v-for="row in rows"
              :key="row._key"
              class="grid gap-2 p-3 sm:grid-cols-[150px_minmax(0,1fr)_auto] sm:items-center"
            >
              <input v-if="!editingId" v-model="row.id" class="field mono text-[11px]" spellcheck="false" />
              <span v-else class="mono truncate text-[11px] text-muted-foreground">{{ editingId }}</span>
              <div class="min-w-0">
                <p class="truncate text-xs font-medium">{{ row.name }}</p>
                <p class="mono truncate text-[10px] text-muted-foreground">
                  {{ row.transport === 'stdio' ? [row.command, ...(row.args ?? [])].join(' ') : row.url }}
                </p>
              </div>
              <span class="mono rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">
                {{ row.transport }}
              </span>
            </div>
          </div>
        </div>

        <p v-else-if="!importText.trim()" class="mt-3 text-[11px] text-muted-foreground">{{ t('mcps.json.hint') }}</p>
      </template>

      <template v-else>
        <div class="grid gap-3 sm:grid-cols-2">
          <label class="block">
            <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.form.name') }}</span>
            <input v-model="manual.name" class="field mt-1.5 text-xs" :placeholder="t('mcps.form.namePlaceholder')" />
          </label>
          <label class="block">
            <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.form.id') }}</span>
            <input
              v-model="manual.id"
              class="field mono mt-1.5 text-xs"
              :disabled="Boolean(editingId)"
              placeholder="files"
              @input="idTouched = true"
            />
            <span class="mt-1 block text-[10px] text-muted-foreground">
              {{ editingId ? t('mcps.form.idImmutable') : t('mcps.form.idAuto') }}
            </span>
          </label>
          <label class="block sm:col-span-2">
            <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.form.desc') }}</span>
            <input
              v-model="manual.description"
              class="field mt-1.5 text-xs"
              :placeholder="t('mcps.form.descPlaceholder')"
            />
          </label>

          <div class="block">
            <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.form.transport') }}</span>
            <UiSelect v-model="manual.transport" :options="transportOptions" class="mt-1.5" />
          </div>
          <label class="block">
            <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.form.timeout') }}</span>
            <input
              v-model="manual.timeoutSec"
              type="number"
              min="1"
              max="600"
              class="field mono mt-1.5 text-xs"
              :placeholder="t('mcps.form.timeoutPlaceholder', { sec: defaultMcpTimeoutSec })"
            />
          </label>

          <template v-if="manual.transport === 'stdio'">
            <label class="block">
              <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.form.command') }}</span>
              <input v-model="manual.command" class="field mono mt-1.5 text-xs" placeholder="npx / node / python3" />
            </label>
            <label class="block">
              <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.form.cwd') }}</span>
              <input
                v-model="manual.cwd"
                class="field mono mt-1.5 text-xs"
                :placeholder="t('mcps.form.cwdPlaceholder')"
              />
            </label>
            <label class="block sm:col-span-2">
              <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.form.args') }}</span>
              <textarea v-model="manual.argsText" class="field mono mt-1.5 h-20 text-xs" />
            </label>
            <label class="block sm:col-span-2">
              <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.form.env') }}</span>
              <textarea v-model="manual.envText" class="field mono mt-1.5 h-16 text-xs" placeholder='{"API_KEY":"…"}' />
            </label>
          </template>

          <template v-else>
            <label class="block sm:col-span-2">
              <span class="text-xs font-medium text-muted-foreground">URL</span>
              <input v-model="manual.url" class="field mono mt-1.5 text-xs" placeholder="https://mcp.example.com/mcp" />
            </label>
            <label class="block sm:col-span-2">
              <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.form.headers') }}</span>
              <textarea
                v-model="manual.headersText"
                class="field mono mt-1.5 h-16 text-xs"
                placeholder='{"Authorization":"Bearer …"}'
              />
            </label>
          </template>

          <div class="flex items-center justify-between rounded-lg border px-4 py-2.5 sm:col-span-2">
            <div>
              <p class="text-xs font-medium">{{ t('mcps.form.enabled') }}</p>
              <p class="text-[11px] text-muted-foreground">{{ t('mcps.form.enabledHint') }}</p>
            </div>
            <Switch v-model="manual.enabled" />
          </div>
        </div>
      </template>

      <p
        v-if="formNotice"
        class="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700"
      >
        {{ formNotice }}
      </p>

      <template #footer>
        <p class="text-[11px] text-muted-foreground">
          {{ editingId ? t('mcps.modal.footerEdit') : t('mcps.modal.footerAdd') }}
        </p>
        <div class="flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" @click="formOpen = false">{{ t('common.cancel') }}</Button>
          <Button
            v-if="editingId"
            size="sm"
            :disabled="saving"
            @click="addMode === 'json' ? submitEditJson() : submitManual()"
          >
            {{ t('common.save') }}
          </Button>
          <Button
            v-else-if="addMode === 'json'"
            size="sm"
            :disabled="saving || rows.length === 0"
            @click="submitImport"
          >
            <Plus class="h-3.5 w-3.5" />
            {{ t('common.add') }}{{ rows.length ? ` ${rows.length}` : '' }}
          </Button>
          <Button v-else size="sm" :disabled="saving" @click="submitManual">
            <Plus class="h-3.5 w-3.5" />
            {{ t('common.add') }}
          </Button>
        </div>
      </template>
    </Modal>

    <Modal
      :open="detailOpen"
      :title="detail ? `${localizedServerName(detail)} · ${detail.id}` : t('mcps.detail.title')"
      :description="t('mcps.detail.desc')"
      width="lg"
      @close="detailOpen = false"
    >
      <template v-if="detail">
        <div class="grid gap-3 sm:grid-cols-3">
          <div class="rounded-lg border p-3">
            <p class="text-[10px] uppercase tracking-wide text-muted-foreground">{{ t('mcps.detail.status') }}</p>
            <p class="mt-1 text-xs">
              <span class="rounded-full border px-2 py-0.5 text-[10px]" :class="statusTone(detail.state?.status)">
                {{ statusText(detail.state?.status) }}
              </span>
              <span class="ml-2 text-muted-foreground">{{
                t('mcps.detail.exposedTools', { count: detail.endpoint?.toolCount ?? 0 })
              }}</span>
            </p>
          </div>
          <div class="rounded-lg border p-3">
            <p class="text-[10px] uppercase tracking-wide text-muted-foreground">{{ t('mcps.detail.transport') }}</p>
            <p class="mt-1 text-xs">
              <span class="mono rounded-full border px-2 py-0.5 text-[10px]" :class="transportTone(detail.transport)">
                {{ transportLabel(detail.transport) }}
              </span>
              <span class="ml-2 text-muted-foreground">
                {{
                  detail.timeoutMs !== undefined
                    ? t('mcps.detail.timeoutCustom', { sec: Math.round(detail.timeoutMs / 1000) })
                    : t('mcps.detail.timeoutDefault', { sec: defaultMcpTimeoutSec })
                }}
              </span>
            </p>
          </div>
          <div class="rounded-lg border p-3">
            <p class="text-[10px] uppercase tracking-wide text-muted-foreground">{{ t('mcps.detail.capabilities') }}</p>
            <p class="mt-1 text-xs text-muted-foreground">
              {{
                t('mcps.detail.capSummary', {
                  tools: detailTools.length,
                  resources: detailResources.length,
                  prompts: detailPrompts.length
                })
              }}
            </p>
          </div>
        </div>

        <div class="mt-3 rounded-lg border p-3">
          <p class="text-[10px] uppercase tracking-wide text-muted-foreground">{{ t('mcps.detail.source') }}</p>
          <p class="mono mt-1 break-all text-[11px] text-muted-foreground">{{ sourceOf(detail) }}</p>
          <p v-if="detail.cwd" class="mono mt-1 break-all text-[11px] text-muted-foreground">cwd: {{ detail.cwd }}</p>
          <p v-if="detail.env && Object.keys(detail.env).length" class="mt-1 text-[11px] text-muted-foreground">
            {{ t('mcps.detail.envKeys', { keys: Object.keys(detail.env).join(', ') }) }}
          </p>
          <p v-if="detail.state?.lastError" class="mt-1 text-[11px] text-rose-600">{{ detail.state.lastError }}</p>
        </div>

        <div class="mt-3 grid gap-2 rounded-lg border p-3">
          <div class="flex items-center gap-2">
            <span class="w-9 shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">{{
              t('common.local')
            }}</span>
            <code class="mono min-w-0 flex-1 break-all rounded bg-secondary/60 px-2 py-1 text-[11px]">{{
              detailAddresses.local
            }}</code>
            <Button
              variant="ghost"
              size="sm"
              class="h-6 w-6 shrink-0 p-0 text-muted-foreground"
              :title="t('mcps.copyLocal')"
              @click="copy(detailAddresses.local, t('common.copiedLocalUrl'))"
            >
              <Copy class="h-3 w-3" />
            </Button>
          </div>
          <div v-if="detailAddresses.relay" class="flex items-center gap-2">
            <span class="w-9 shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">
              {{ relayPublic ? t('common.public') : t('common.relay') }}
            </span>
            <code class="mono min-w-0 flex-1 break-all rounded bg-secondary/60 px-2 py-1 text-[11px]">{{
              detailAddresses.relay
            }}</code>
            <Button
              variant="ghost"
              size="sm"
              class="h-6 w-6 shrink-0 p-0 text-muted-foreground"
              :title="t('mcps.copyRelay')"
              @click="copy(detailAddresses.relay, t('common.copiedRelayUrl'))"
            >
              <Copy class="h-3 w-3" />
            </Button>
          </div>
          <p class="text-[11px] text-muted-foreground">
            {{ detailAddresses.relay ? t('mcps.detail.urlHint') : relayHintText }}
          </p>
        </div>

        <div class="mt-4">
          <div class="flex gap-1 rounded-lg border p-1">
            <button
              v-for="tab in tabs"
              :key="tab.key"
              type="button"
              class="flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors"
              :class="
                detailTab === tab.key
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-secondary'
              "
              @click="detailTab = tab.key"
            >
              {{ tab.label }}
              <span
                class="rounded-full px-1.5 text-[10px]"
                :class="detailTab === tab.key ? 'bg-white/20' : 'bg-secondary'"
                >{{ tab.count }}</span
              >
            </button>
          </div>

          <div v-if="detailTab === 'set'" class="mt-2">
            <div v-if="detailTools.length" class="flex flex-wrap gap-1">
              <span
                v-for="tool in detailTools"
                :key="tool.name"
                class="mono rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground"
                :title="tool.description"
                >{{ tool.name }}</span
              >
            </div>
            <p v-else class="rounded-lg border bg-secondary/30 px-3 py-6 text-center text-[11px] text-muted-foreground">
              {{ t('mcps.detail.noTools') }}
            </p>
          </div>

          <div v-else-if="detailTab === 'tools'" class="mt-2 max-h-[420px] divide-y overflow-y-auto rounded-lg border">
            <details v-for="tool in detailTools" :key="tool.name" class="group px-3 py-2">
              <summary class="flex cursor-pointer list-none items-start gap-2">
                <span class="mono shrink-0 text-xs font-medium">{{ tool.name }}</span>
                <span class="line-clamp-2 flex-1 text-[11px] text-muted-foreground">
                  {{ tool.description || t('mcps.detail.noDesc') }}
                </span>
                <span v-if="requiredOf(tool).length" class="shrink-0 text-[10px] text-muted-foreground">
                  {{ t('mcps.detail.requiredCount', { count: requiredOf(tool).length }) }}
                </span>
              </summary>
              <div v-if="schemaOf(tool)" class="mt-2">
                <p class="text-[10px] uppercase tracking-wide text-muted-foreground">{{ t('mcps.detail.schema') }}</p>
                <pre class="mono mt-1 max-h-56 overflow-auto rounded bg-secondary/60 p-2 text-[10px]">{{
                  schemaOf(tool)
                }}</pre>
              </div>
              <p v-else class="mt-1.5 text-[11px] text-muted-foreground">{{ t('mcps.detail.noArgs') }}</p>
            </details>
            <p v-if="!detailTools.length" class="px-3 py-6 text-center text-[11px] text-muted-foreground">
              {{ t('mcps.detail.noToolDetail') }}
            </p>
          </div>

          <div
            v-else-if="detailTab === 'resources'"
            class="mt-2 max-h-[420px] divide-y overflow-y-auto rounded-lg border"
          >
            <div v-for="resource in detailResources" :key="resource.uri" class="px-3 py-2">
              <div class="flex flex-wrap items-baseline gap-2">
                <span class="text-xs font-medium">{{ resource.title || resource.name }}</span>
                <span v-if="resource.mimeType" class="mono text-[10px] text-muted-foreground">
                  {{ resource.mimeType }}
                </span>
              </div>
              <p class="mono mt-0.5 break-all text-[10px] text-muted-foreground">{{ resource.uri }}</p>
              <p v-if="resource.description" class="mt-1 text-[11px] text-muted-foreground">
                {{ resource.description }}
              </p>
            </div>
            <p v-if="!detailResources.length" class="px-3 py-6 text-center text-[11px] text-muted-foreground">
              {{ t('mcps.detail.noResources') }}
            </p>
          </div>

          <div v-else class="mt-2 max-h-[420px] divide-y overflow-y-auto rounded-lg border">
            <div v-for="prompt in detailPrompts" :key="prompt.name" class="px-3 py-2">
              <div class="flex flex-wrap items-baseline gap-2">
                <span class="mono text-xs font-medium">{{ prompt.name }}</span>
                <span v-if="prompt.title" class="text-[11px] text-muted-foreground">{{ prompt.title }}</span>
              </div>
              <p v-if="prompt.description" class="mt-1 text-[11px] text-muted-foreground">
                {{ prompt.description }}
              </p>
              <p v-if="prompt.arguments?.length" class="mt-1 flex flex-wrap gap-1">
                <span
                  v-for="argument in prompt.arguments"
                  :key="argument.name"
                  class="mono rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground"
                  :title="argument.description"
                >
                  {{ argument.name }}{{ argument.required ? '*' : '' }}
                </span>
              </p>
            </div>
            <p v-if="!detailPrompts.length" class="px-3 py-6 text-center text-[11px] text-muted-foreground">
              {{ t('mcps.detail.noPrompts') }}
            </p>
          </div>
        </div>

        <div class="mt-3">
          <div class="flex items-center justify-between">
            <p class="text-[10px] uppercase tracking-wide text-muted-foreground">{{ t('mcps.detail.snippet') }}</p>
            <div class="flex items-center gap-2">
              <Button variant="ghost" size="sm" @click="copy(detailSnippet, t('common.copiedConfig'))">
                <Copy class="h-3 w-3" />
                {{ t('common.copy') }}
              </Button>
            </div>
          </div>
          <pre class="mono mt-1.5 max-h-52 overflow-auto rounded-lg bg-secondary/60 p-3 text-[11px]">{{
            detailSnippet
          }}</pre>
        </div>
      </template>

      <template #footer>
        <p class="text-[11px] text-muted-foreground">
          {{ detail && !editable(detail) ? t('mcps.detail.footerBuiltin') : t('mcps.detail.footerNormal') }}
        </p>
        <div class="flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" @click="detailOpen = false">{{ t('common.close') }}</Button>
          <Button v-if="detail && editable(detail)" variant="outline" size="sm" @click="openEdit(detail)">
            <Pencil class="h-3.5 w-3.5" />
            {{ t('common.edit') }}
          </Button>
          <Button
            v-if="detail"
            variant="outline"
            size="sm"
            class="text-rose-600"
            :disabled="busy === detail.id"
            @click="remove(detail)"
          >
            <Trash2 class="h-3.5 w-3.5" />
            {{ t('common.delete') }}
          </Button>
        </div>
      </template>
    </Modal>

    <AccessGuide v-if="guideOpen" :open="guideOpen" @close="guideOpen = false" />
  </div>
</template>
