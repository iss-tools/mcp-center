<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { AlertTriangle, ClipboardPaste, Pencil, Plus } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { Select, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { parseMcpConfig, toRegistrationConfig, type ImportedMcp } from '@/lib/mcp-import'
import KeyValueEditor from '@/components/mcp/KeyValueEditor.vue'
import { isServerActive } from '@/lib/mcp-status'
import type { ServerEntry, ServerTransport } from '@/types'

const SEARCH_ENV_PRESETS = [
  'MCP_WEB_SEARCH_PROVIDER',
  'MCP_WEB_SEARCH_FALLBACKS',
  'SEARXNG_URL',
  'TAVILY_API_KEY',
  'GOOGLE_SEARCH_API_KEY',
  'GOOGLE_SEARCH_CX',
  'EXA_API_KEY',
  'JINA_API_KEY',
  'BOCHA_API_KEY',
  'ZHIPU_API_KEY',
  'BING_SEARCH_API_KEY'
]

const props = defineProps<{
  open: boolean
  editingEntry?: ServerEntry
}>()

const emit = defineEmits<{
  close: []
}>()

const center = useCenter()
const { t } = useI18n()

const defaultMcpTimeoutSec = computed(() => Math.round((center.state.value?.config.mcpTimeoutMs ?? 120_000) / 1000))
const ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/

interface EditableImportRow extends ImportedMcp {
  _key: number
}

type AuthType = 'none' | 'bearer' | 'api-key' | 'basic' | 'oauth'
type ExitAuthMode = 'local-open' | 'required' | 'none'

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
  authType: AuthType
  authToken: string
  authApiKeyIn: 'header' | 'query'
  authApiKeyHeader: string
  authApiKeyValue: string
  authBasicUser: string
  authBasicPass: string
  authOAuthClientId: string
  authOAuthClientSecret: string
  authOAuthScopes: string
  exitAuthMode: ExitAuthMode
  exitAllowOAuth: boolean
  timeoutSec: string
  enabled: boolean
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
  authType: 'none',
  authToken: '',
  authApiKeyIn: 'header',
  authApiKeyHeader: 'X-API-Key',
  authApiKeyValue: '',
  authBasicUser: '',
  authBasicPass: '',
  authOAuthClientId: '',
  authOAuthClientSecret: '',
  authOAuthScopes: '',
  exitAuthMode: 'local-open',
  exitAllowOAuth: true,
  timeoutSec: '',
  enabled: true
})

let nextImportRowKey = 1

const addMode = ref<'json' | 'manual'>('json')
const importText = ref('')
const rows = ref<EditableImportRow[]>([])
const formNotice = ref('')
const saving = ref(false)
const manual = reactive<ManualDraft>(emptyManual())
const idTouched = ref(false)

const editingId = computed(() => props.editingEntry?.id ?? '')
const isBuiltinEdit = computed(() => props.editingEntry?.transport === 'builtin')
const parsed = computed(() => parseMcpConfig(importText.value))

const transportOptions = computed<SelectOption<ServerTransport>[]>(() => [
  { value: 'stdio', label: t('mcps.form.transportStdio') },
  { value: 'http', label: t('mcps.form.transportHttp') },
  { value: 'sse', label: 'sse' }
])

const authTypeOptions = computed<SelectOption<AuthType>[]>(() => [
  { value: 'none', label: t('mcps.auth.none') },
  { value: 'bearer', label: 'Bearer Token' },
  { value: 'api-key', label: 'API Key' },
  { value: 'basic', label: 'Basic Auth' },
  { value: 'oauth', label: 'OAuth 2.1 (PKCE)' }
])

const apiKeyInOptions = computed<SelectOption<'header' | 'query'>[]>(() => [
  { value: 'header', label: 'Header' },
  { value: 'query', label: 'Query' }
])

const exitAuthOptions = computed<SelectOption<ExitAuthMode>[]>(() => [
  { value: 'local-open', label: t('groups.auth.localOpen') },
  { value: 'required', label: t('groups.auth.required') },
  { value: 'none', label: t('groups.auth.none') }
])

watch(parsed, (result) => {
  rows.value = result.mcps.map((item) => ({ ...item, _key: nextImportRowKey++ }))
})

watch(
  () => [props.open, props.editingEntry] as const,
  ([open, entry]) => {
    if (!open) return
    formNotice.value = ''
    addMode.value = entry?.transport === 'builtin' ? 'manual' : 'json'
    if (entry) {
      const auth = entry.auth
      Object.assign(manual, {
        ...emptyManual(),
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
        authType: auth?.type ?? 'none',
        authToken: auth?.type === 'bearer' ? auth.token : '',
        authApiKeyIn: auth?.type === 'api-key' ? (auth.in ?? 'header') : 'header',
        authApiKeyHeader:
          auth?.type === 'api-key'
            ? auth.in === 'query'
              ? (auth.queryParam ?? 'api_key')
              : (auth.header ?? 'X-API-Key')
            : 'X-API-Key',
        authApiKeyValue: auth?.type === 'api-key' ? auth.value : '',
        authBasicUser: auth?.type === 'basic' ? auth.username : '',
        authBasicPass: auth?.type === 'basic' ? auth.password : '',
        authOAuthClientId: auth?.type === 'oauth' ? (auth.clientId ?? '') : '',
        authOAuthClientSecret: auth?.type === 'oauth' ? (auth.clientSecret ?? '') : '',
        authOAuthScopes: auth?.type === 'oauth' ? (auth.scopes ?? []).join(' ') : '',
        exitAuthMode: entry.exitAuth?.mode ?? 'local-open',
        exitAllowOAuth: entry.exitAuth?.allowOAuth !== false,
        timeoutSec: entry.timeoutMs !== undefined ? String(Math.round(entry.timeoutMs / 1000)) : '',
        enabled: isServerActive(entry)
      })
      idTouched.value = true
      importText.value = toRegistrationConfig(entry)
    } else {
      Object.assign(manual, emptyManual())
      idTouched.value = false
      importText.value = ''
      rows.value = []
    }
  },
  { immediate: true }
)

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
    emit('close')
  } catch (cause) {
    formNotice.value = cause instanceof Error ? cause.message : String(cause)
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
    emit('close')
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
    expose: manual.enabled,
    exitAuth: { mode: manual.exitAuthMode, allowOAuth: manual.exitAllowOAuth }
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
    if (manual.transport === 'builtin') {
      const env = parseMap(manual.envText, t('mcps.form.env'))
      payload.env = env ?? {}
    } else if (manual.transport === 'stdio') {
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
      if (manual.authType === 'none') {
        payload.auth = null
      } else if (manual.authType === 'bearer') {
        payload.auth = { type: 'bearer', token: manual.authToken.trim() }
      } else if (manual.authType === 'api-key') {
        payload.auth =
          manual.authApiKeyIn === 'query'
            ? {
                type: 'api-key',
                in: 'query',
                queryParam: manual.authApiKeyHeader.trim() || 'api_key',
                value: manual.authApiKeyValue.trim()
              }
            : {
                type: 'api-key',
                in: 'header',
                header: manual.authApiKeyHeader.trim() || 'X-API-Key',
                value: manual.authApiKeyValue.trim()
              }
      } else if (manual.authType === 'basic') {
        payload.auth = {
          type: 'basic',
          username: manual.authBasicUser.trim(),
          password: manual.authBasicPass
        }
      } else if (manual.authType === 'oauth') {
        const scopes = manual.authOAuthScopes
          .split(/[\s,]+/)
          .map((item) => item.trim())
          .filter(Boolean)
        payload.auth = {
          type: 'oauth',
          ...(manual.authOAuthClientId.trim() ? { clientId: manual.authOAuthClientId.trim() } : {}),
          ...(manual.authOAuthClientSecret.trim() ? { clientSecret: manual.authOAuthClientSecret.trim() } : {}),
          ...(scopes.length ? { scopes } : {})
        }
      }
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
    emit('close')
  } catch (cause) {
    formNotice.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Modal
    :open="open"
    :title="editingId ? t('mcps.modal.editTitle', { id: editingId }) : t('mcps.modal.addTitle')"
    :description="editingId ? t('mcps.modal.editDesc') : t('mcps.modal.addDesc')"
    width="lg"
    @close="emit('close')"
  >
    <div v-if="!isBuiltinEdit" class="mb-4 flex gap-1 rounded-lg border p-1">
      <button
        type="button"
        class="flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors"
        :class="addMode === 'json' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'"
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
          <input v-if="isBuiltinEdit" :value="t('common.builtin')" disabled class="field mt-1.5 text-xs" />
          <Select v-else v-model="manual.transport" :options="transportOptions" class="mt-1.5" />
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

        <template v-if="manual.transport === 'builtin'">
          <KeyValueEditor
            v-model="manual.envText"
            :label="t('mcps.form.env')"
            key-placeholder="ENV_KEY"
            value-placeholder="value"
            :json-placeholder="
              manual.id === 'search'
                ? '{\n  &quot;TAVILY_API_KEY&quot;: &quot;tvly-...&quot;,\n  &quot;MCP_WEB_SEARCH_PROVIDER&quot;: &quot;tavily&quot;\n}'
                : '{&quot;API_KEY&quot;:&quot;…&quot;}'
            "
            :presets="manual.id === 'search' ? SEARCH_ENV_PRESETS : []"
          />
        </template>

        <template v-else-if="manual.transport === 'stdio'">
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
          <KeyValueEditor
            v-model="manual.envText"
            :label="t('mcps.form.env')"
            key-placeholder="ENV_KEY"
            value-placeholder="value"
            json-placeholder='{"API_KEY":"…"}'
          />
        </template>

        <template v-else>
          <label class="block sm:col-span-2">
            <span class="text-xs font-medium text-muted-foreground">URL</span>
            <input v-model="manual.url" class="field mono mt-1.5 text-xs" placeholder="https://mcp.example.com/mcp" />
          </label>
          <div class="block sm:col-span-2">
            <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.auth.label') }}</span>
            <Select v-model="manual.authType" :options="authTypeOptions" class="mt-1.5" />
          </div>
          <label v-if="manual.authType === 'bearer'" class="block sm:col-span-2">
            <span class="text-xs font-medium text-muted-foreground">Token</span>
            <input
              v-model="manual.authToken"
              type="password"
              class="field mono mt-1.5 text-xs"
              placeholder="sk-... / ${MY_API_TOKEN}"
            />
          </label>
          <template v-else-if="manual.authType === 'api-key'">
            <div class="block">
              <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.auth.apiKeyIn') }}</span>
              <Select v-model="manual.authApiKeyIn" :options="apiKeyInOptions" class="mt-1.5" />
            </div>
            <label class="block">
              <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.auth.apiKeyName') }}</span>
              <input
                v-model="manual.authApiKeyHeader"
                class="field mono mt-1.5 text-xs"
                :placeholder="manual.authApiKeyIn === 'query' ? 'api_key' : 'X-API-Key'"
              />
            </label>
            <label class="block sm:col-span-2">
              <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.auth.apiKeyValue') }}</span>
              <input
                v-model="manual.authApiKeyValue"
                type="password"
                class="field mono mt-1.5 text-xs"
                placeholder="${MY_API_KEY}"
              />
            </label>
          </template>
          <template v-else-if="manual.authType === 'basic'">
            <label class="block">
              <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.auth.username') }}</span>
              <input v-model="manual.authBasicUser" class="field mono mt-1.5 text-xs" />
            </label>
            <label class="block">
              <span class="text-xs font-medium text-muted-foreground">{{ t('mcps.auth.password') }}</span>
              <input v-model="manual.authBasicPass" type="password" class="field mono mt-1.5 text-xs" />
            </label>
          </template>
          <template v-else-if="manual.authType === 'oauth'">
            <label class="block">
              <span class="text-xs font-medium text-muted-foreground">Client ID</span>
              <input
                v-model="manual.authOAuthClientId"
                class="field mono mt-1.5 text-xs"
                :placeholder="t('mcps.auth.oauthDcrPlaceholder')"
              />
            </label>
            <label class="block">
              <span class="text-xs font-medium text-muted-foreground">Client Secret</span>
              <input
                v-model="manual.authOAuthClientSecret"
                type="password"
                class="field mono mt-1.5 text-xs"
                :placeholder="t('mcps.auth.oauthOptional')"
              />
            </label>
            <label class="block sm:col-span-2">
              <span class="text-xs font-medium text-muted-foreground">Scopes</span>
              <input v-model="manual.authOAuthScopes" class="field mono mt-1.5 text-xs" placeholder="read write" />
              <span class="mt-1 block text-[10px] text-muted-foreground">{{ t('mcps.auth.oauthHint') }}</span>
            </label>
          </template>
          <KeyValueEditor
            v-model="manual.headersText"
            :label="t('mcps.form.headers')"
            key-placeholder="Header-Name"
            value-placeholder="value"
            json-placeholder='{"X-Custom-Header":"…"}'
          />
        </template>

        <div class="rounded-lg border px-4 py-3 sm:col-span-2">
          <div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div>
              <span class="text-xs font-medium text-muted-foreground">{{ t('groups.auth.label') }}</span>
              <Select v-model="manual.exitAuthMode" :options="exitAuthOptions" class="mt-1.5" />
            </div>
            <label v-if="manual.exitAuthMode !== 'none'" class="flex items-center gap-2 pb-1.5 text-xs">
              <Switch v-model="manual.exitAllowOAuth" />
              <span>{{ t('groups.auth.allowOAuthTitle') }}</span>
            </label>
          </div>
          <p class="mt-1.5 text-[11px] text-muted-foreground">{{ t('groups.auth.allowOAuthDesc') }}</p>
        </div>

        <div class="flex items-center justify-between rounded-lg border px-4 py-2.5 sm:col-span-2">
          <div>
            <p class="text-xs font-medium">{{ t('mcps.form.enabled') }}</p>
            <p class="text-[11px] text-muted-foreground">{{ t('mcps.form.enabledHint') }}</p>
          </div>
          <Switch v-model="manual.enabled" />
        </div>
      </div>
    </template>

    <p v-if="formNotice" class="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">
      {{ formNotice }}
    </p>

    <template #footer>
      <p class="text-[11px] text-muted-foreground">
        {{ editingId ? t('mcps.modal.footerEdit') : t('mcps.modal.footerAdd') }}
      </p>
      <div class="flex shrink-0 items-center gap-2">
        <Button variant="outline" size="sm" @click="emit('close')">{{ t('common.cancel') }}</Button>
        <Button
          v-if="editingId"
          size="sm"
          :disabled="saving"
          @click="addMode === 'json' ? submitEditJson() : submitManual()"
        >
          {{ t('common.save') }}
        </Button>
        <Button v-else-if="addMode === 'json'" size="sm" :disabled="saving || rows.length === 0" @click="submitImport">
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
</template>
