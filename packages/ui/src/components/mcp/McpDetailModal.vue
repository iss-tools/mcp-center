<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { isHighRiskTool, matchesToolPattern, type EndpointAuthMode } from '@iss-ai/mcp-center-shared'
import { Copy, Pencil, Trash2 } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { Select, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { addressesFor, relayBase, relayHint } from '@/lib/addresses'
import { localizedServerName } from '@/lib/i18n-entities'
import { toMcpServersConfig } from '@/lib/mcp-import'
import {
  serverSourceOf,
  serverStatusText,
  serverStatusTone,
  serverTransportLabel,
  serverTransportTone
} from '@/lib/mcp-status'
import type { ServerEntry, ServerPrompt, ServerResource, ServerToolDetail } from '@/types'

const props = defineProps<{
  open: boolean
  detail?: ServerEntry
  busyId: string
}>()

const emit = defineEmits<{
  close: []
  edit: [entry: ServerEntry]
  remove: [entry: ServerEntry]
}>()

const center = useCenter()
const { t } = useI18n()

const status = computed(() => center.status.value ?? undefined)
const defaultMcpTimeoutSec = computed(() => Math.round((center.state.value?.config.mcpTimeoutMs ?? 120_000) / 1000))
const relayPublic = computed(() => Boolean(relayBase(status.value)?.public))
const relayHintText = computed(() => relayHint(status.value))

const detailTab = ref<'set' | 'tools' | 'resources' | 'prompts'>('set')
const savingTools = ref(false)
const savingAuth = ref(false)

const exitAuthOptions = computed<SelectOption<EndpointAuthMode>[]>(() => [
  { value: 'local-open', label: t('groups.auth.localOpen') },
  { value: 'required', label: t('groups.auth.required') },
  { value: 'none', label: t('groups.auth.none') }
])

const exitAuthMode = computed<EndpointAuthMode>(() => props.detail?.exitAuth?.mode ?? 'local-open')
const exitAllowOAuth = computed<boolean>(() => props.detail?.exitAuth?.allowOAuth !== false)

async function updateExitAuth(patch: { mode?: EndpointAuthMode; allowOAuth?: boolean }): Promise<void> {
  if (!props.detail) return
  savingAuth.value = true
  try {
    const next = {
      mode: patch.mode ?? exitAuthMode.value,
      allowOAuth: patch.allowOAuth ?? exitAllowOAuth.value
    }
    await center.updateServer(props.detail.id, { exitAuth: next } as Partial<ServerEntry>)
  } catch (cause) {
    center.showToast(cause instanceof Error ? cause.message : String(cause))
  } finally {
    savingAuth.value = false
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) detailTab.value = 'set'
  }
)

const detailTools = computed<ServerToolDetail[]>(() => {
  const list = props.detail?.capabilities?.tools ?? []
  if (list.length) return list
  return (props.detail?.toolNames ?? []).map((name) => ({ name, description: '', inputSchema: {} }))
})
const detailResources = computed<ServerResource[]>(() => props.detail?.capabilities?.resources ?? [])
const detailPrompts = computed<ServerPrompt[]>(() => props.detail?.capabilities?.prompts ?? [])

function isToolEnabled(toolName: string): boolean {
  const filter = props.detail?.tools
  if (!filter) return true
  if (filter.deny?.some((pattern) => matchesToolPattern(pattern, toolName))) return false
  if (filter.allow?.length && !filter.allow.some((pattern) => matchesToolPattern(pattern, toolName))) return false
  return true
}

const enabledToolsCount = computed(() => detailTools.value.filter((tool) => isToolEnabled(tool.name)).length)

async function applyToolDeny(denyList: string[]): Promise<void> {
  if (!props.detail) return
  savingTools.value = true
  try {
    const tools = denyList.length > 0 ? { allow: [], deny: denyList } : null
    await center.updateServer(props.detail.id, { tools } as Partial<ServerEntry>)
  } catch (cause) {
    center.showToast(cause instanceof Error ? cause.message : String(cause))
  } finally {
    savingTools.value = false
  }
}

async function toggleTool(toolName: string, nextValue: boolean): Promise<void> {
  const nextDeny = detailTools.value
    .filter((tool) => (tool.name === toolName ? !nextValue : !isToolEnabled(tool.name)))
    .map((tool) => tool.name)
  await applyToolDeny(nextDeny)
}

async function enableAllTools(): Promise<void> {
  await applyToolDeny([])
}

async function enableReadOnlyTools(): Promise<void> {
  const nextDeny = detailTools.value.filter((tool) => isHighRiskTool({ tool: tool.name })).map((tool) => tool.name)
  await applyToolDeny(nextDeny)
}

async function disableAllTools(): Promise<void> {
  await applyToolDeny(detailTools.value.map((tool) => tool.name))
}

const tabs = computed(() => [
  { key: 'set' as const, label: t('mcps.detail.tab.set'), count: detailTools.value.length },
  { key: 'tools' as const, label: t('mcps.detail.tab.tools'), count: detailTools.value.length },
  { key: 'resources' as const, label: t('mcps.detail.tab.resources'), count: detailResources.value.length },
  { key: 'prompts' as const, label: t('mcps.detail.tab.prompts'), count: detailPrompts.value.length }
])

const detailAddresses = computed(() =>
  props.detail ? addressesFor(status.value, props.detail.id) : { local: '', relay: '', public: false }
)

const detailSnippet = computed(() =>
  props.detail ? toMcpServersConfig(props.detail, detailAddresses.value.relay || detailAddresses.value.local) : ''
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

async function copy(value: string, label: string): Promise<void> {
  await center.copyText(value, label)
}
</script>

<template>
  <Modal
    :open="open"
    :title="detail ? `${localizedServerName(detail)} · ${detail.id}` : t('mcps.detail.title')"
    :description="t('mcps.detail.desc')"
    width="lg"
    @close="emit('close')"
  >
    <template v-if="detail">
      <div class="grid gap-3 sm:grid-cols-3">
        <div class="rounded-lg border p-3">
          <p class="text-[10px] uppercase tracking-wide text-muted-foreground">{{ t('mcps.detail.status') }}</p>
          <p class="mt-1 text-xs">
            <span class="rounded-full border px-2 py-0.5 text-[10px]" :class="serverStatusTone(detail.state?.status)">
              {{ serverStatusText(t, detail.state?.status) }}
            </span>
            <span class="ml-2 text-muted-foreground">{{
              t('mcps.detail.exposedTools', { count: detail.endpoint?.toolCount ?? 0 })
            }}</span>
          </p>
        </div>
        <div class="rounded-lg border p-3">
          <p class="text-[10px] uppercase tracking-wide text-muted-foreground">{{ t('mcps.detail.transport') }}</p>
          <p class="mt-1 text-xs">
            <span
              class="mono rounded-full border px-2 py-0.5 text-[10px]"
              :class="serverTransportTone(detail.transport)"
            >
              {{ serverTransportLabel(t, detail.transport) }}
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
        <p class="mono mt-1 break-all text-[11px] text-muted-foreground">{{ serverSourceOf(t, detail) }}</p>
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

      <div class="mt-3 rounded-lg border p-3">
        <div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div>
            <span class="text-[10px] uppercase tracking-wide text-muted-foreground">{{ t('groups.auth.label') }}</span>
            <Select
              :model-value="exitAuthMode"
              :options="exitAuthOptions"
              :disabled="savingAuth"
              class="mt-1"
              @update:model-value="(mode) => mode && updateExitAuth({ mode })"
            />
          </div>
          <label v-if="exitAuthMode !== 'none'" class="flex items-center gap-2 pb-1.5 text-xs">
            <Switch
              :model-value="exitAllowOAuth"
              :disabled="savingAuth"
              @update:model-value="(allowOAuth: boolean) => updateExitAuth({ allowOAuth })"
            />
            <span>{{ t('groups.auth.allowOAuthTitle') }}</span>
          </label>
        </div>
        <p class="mt-1.5 text-[11px] text-muted-foreground">{{ t('groups.auth.allowOAuthDesc') }}</p>
      </div>

      <div class="mt-4">
        <div class="flex gap-1 rounded-lg border p-1">
          <button
            v-for="tab in tabs"
            :key="tab.key"
            type="button"
            class="flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs transition-colors"
            :class="
              detailTab === tab.key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'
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

        <div
          v-if="(detailTab === 'set' || detailTab === 'tools') && detailTools.length"
          class="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-secondary/20 px-3 py-2"
        >
          <div class="min-w-0">
            <span class="text-xs font-medium">
              {{ t('mcps.detail.toolsEnabled', { enabled: enabledToolsCount, total: detailTools.length }) }}
            </span>
            <span class="ml-2 text-[11px] text-muted-foreground">{{ t('mcps.detail.toolToggleHint') }}</span>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              class="h-6 px-2 text-[11px]"
              :disabled="savingTools"
              @click="enableAllTools"
            >
              {{ t('mcps.detail.enableAll') }}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="h-6 px-2 text-[11px]"
              :disabled="savingTools"
              @click="enableReadOnlyTools"
            >
              {{ t('mcps.detail.readOnlyOnly') }}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="h-6 px-2 text-[11px]"
              :disabled="savingTools"
              @click="disableAllTools"
            >
              {{ t('mcps.detail.disableAll') }}
            </Button>
          </div>
        </div>

        <div v-if="detailTab === 'set'" class="mt-2">
          <div v-if="detailTools.length" class="flex flex-wrap gap-1.5">
            <button
              v-for="tool in detailTools"
              :key="tool.name"
              type="button"
              class="mono rounded border px-2 py-0.5 text-[10px] transition-colors"
              :class="
                isToolEnabled(tool.name)
                  ? 'border-primary/30 bg-primary/5 text-foreground hover:bg-primary/10'
                  : 'border-dashed text-muted-foreground line-through opacity-55 hover:opacity-80'
              "
              :disabled="savingTools"
              :title="tool.description"
              @click="toggleTool(tool.name, !isToolEnabled(tool.name))"
            >
              {{ tool.name }}
            </button>
          </div>
          <p v-else class="rounded-lg border bg-secondary/30 px-3 py-6 text-center text-[11px] text-muted-foreground">
            {{ t('mcps.detail.noTools') }}
          </p>
        </div>

        <div v-else-if="detailTab === 'tools'" class="mt-2 max-h-[420px] divide-y overflow-y-auto rounded-lg border">
          <details v-for="tool in detailTools" :key="tool.name" class="group px-3 py-2">
            <summary class="flex cursor-pointer list-none items-center gap-2">
              <span
                class="mono shrink-0 text-xs font-medium"
                :class="isToolEnabled(tool.name) ? '' : 'text-muted-foreground line-through'"
              >
                {{ tool.name }}
              </span>
              <span class="line-clamp-2 flex-1 text-[11px] text-muted-foreground">
                {{ tool.description || t('mcps.detail.noDesc') }}
              </span>
              <span v-if="requiredOf(tool).length" class="shrink-0 text-[10px] text-muted-foreground">
                {{ t('mcps.detail.requiredCount', { count: requiredOf(tool).length }) }}
              </span>
              <span class="shrink-0" @click.stop>
                <Switch
                  :model-value="isToolEnabled(tool.name)"
                  :disabled="savingTools"
                  @update:model-value="(val: boolean) => toggleTool(tool.name, val)"
                />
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
        {{ detail?.transport === 'builtin' ? t('mcps.detail.footerBuiltin') : t('mcps.detail.footerNormal') }}
      </p>
      <div class="flex shrink-0 items-center gap-2">
        <Button variant="outline" size="sm" @click="emit('close')">{{ t('common.close') }}</Button>
        <Button v-if="detail" variant="outline" size="sm" @click="emit('edit', detail)">
          <Pencil class="h-3.5 w-3.5" />
          {{ t('common.edit') }}
        </Button>
        <Button
          v-if="detail"
          variant="outline"
          size="sm"
          class="text-rose-600"
          :disabled="busyId === detail.id"
          @click="emit('remove', detail)"
        >
          <Trash2 class="h-3.5 w-3.5" />
          {{ t('common.delete') }}
        </Button>
      </div>
    </template>
  </Modal>
</template>
