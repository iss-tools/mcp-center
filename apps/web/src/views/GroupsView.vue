<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { endpointAllowsTool, isHighRiskTool, qualifyTool, type Endpoint } from '@iss-ai/mcp-center-shared'
import { Copy, KeyRound, Layers, Plus, RefreshCw, Trash2, Waypoints } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Modal } from '@/components/ui/modal'
import { Select, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { addressesFor, relayBase, relayHint } from '@/lib/addresses'
import { confirmDelete } from '@/lib/confirm'
import { localizedServerName } from '@/lib/i18n-entities'
import type { EndpointNaming, EndpointSummary } from '@/types'

const center = useCenter()
const { t } = useI18n()
const servers = computed(() => center.servers.value)
const serverMap = computed(() => new Map(servers.value.map((entry) => [entry.id, entry])))

const groups = computed(() => center.endpoints.value.filter((item) => item.kind === 'group'))

onMounted(() => void center.refreshServers())

const ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/
const status = computed(() => center.status.value ?? undefined)
const relayPublic = computed(() => Boolean(relayBase(status.value)?.public))
const relayHintText = computed(() => relayHint(status.value))

function randomId(): string {
  return `group-${Math.random().toString(36).slice(2, 6)}`
}

function statusText(value?: string): string {
  if (value === 'connecting') return t('common.status.connecting')
  if (value === 'ready') return t('common.status.ready')
  if (value === 'error') return t('common.status.error')
  if (value === 'disabled') return t('common.status.disabled')
  return t('common.status.idle')
}

function mcpTone(id: string): string {
  const statusVal = serverMap.value.get(id)?.state?.status
  if (statusVal === 'ready') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  if (statusVal === 'error') return 'border-rose-200 bg-rose-50 text-rose-700'
  return 'border-slate-200 bg-slate-50 text-slate-500'
}

const groupRows = computed(() =>
  groups.value.map((group) => {
    const addrs = addressesFor(status.value, group.id, group.channel)
    return {
      group,
      localUrl: addrs.local,
      relayUrl: addrs.relay,
      sourceBadges: group.sources.map((id) => {
        const entry = serverMap.value.get(id)
        return {
          id,
          label: entry ? localizedServerName(entry) : id,
          tone: mcpTone(id),
          statusTitle: statusText(entry?.state?.status)
        }
      })
    }
  })
)

interface Draft {
  id: string
  name: string
  description: string
  mcps: string[]
  allSources: boolean
  naming: EndpointNaming
  dedicatedChannel: boolean
  hasExistingChannel: boolean
  enabled: boolean
  deniedTools: string[]
}

const emptyDraft = (): Draft => ({
  id: randomId(),
  name: '',
  description: '',
  mcps: [],
  allSources: false,
  naming: 'auto',
  dedicatedChannel: false,
  hasExistingChannel: false,
  enabled: true,
  deniedTools: []
})

const namingOptions = computed<SelectOption<EndpointNaming>[]>(() => [
  { value: 'auto', label: t('groups.form.namingAuto') },
  { value: 'qualified', label: t('groups.form.namingQualified') }
])

const draft = reactive<Draft>(emptyDraft())
const formOpen = ref(false)
const editingId = ref('')
const formNotice = ref('')
const saving = ref(false)
const busy = ref('')

const candidateToolGroups = computed(() => {
  const selectedServers = draft.allSources
    ? servers.value
    : servers.value.filter((entry) => draft.mcps.includes(entry.id))
  return selectedServers
    .map((entry) => {
      const names = entry.toolNames ?? []
      const descMap = new Map((entry.capabilities?.tools ?? []).map((item) => [item.name, item.description]))
      return {
        serverId: entry.id,
        serverName: localizedServerName(entry),
        tools: names.map((tool) => ({
          serverId: entry.id,
          tool,
          qualified: qualifyTool(entry.id, tool),
          description: descMap.get(tool) ?? ''
        }))
      }
    })
    .filter((group) => group.tools.length > 0)
})

const candidateTools = computed(() => candidateToolGroups.value.flatMap((group) => group.tools))
const deniedSet = computed(() => new Set(draft.deniedTools))
const selectedToolsCount = computed(
  () => candidateTools.value.filter((item) => !deniedSet.value.has(item.qualified)).length
)

function openCreate(): void {
  Object.assign(draft, emptyDraft())
  editingId.value = ''
  formNotice.value = ''
  formOpen.value = true
}

function openEdit(group: EndpointSummary): void {
  const fakeEndpoint = { tools: group.tools } as Endpoint
  const selectedServers = group.allSources
    ? servers.value
    : servers.value.filter((entry) => group.sources.includes(entry.id))
  const denied: string[] = []
  for (const entry of selectedServers) {
    for (const tool of entry.toolNames ?? []) {
      if (!endpointAllowsTool(fakeEndpoint, tool, entry.id)) {
        denied.push(qualifyTool(entry.id, tool))
      }
    }
  }
  Object.assign(draft, {
    id: group.id,
    name: group.name,
    description: group.description ?? '',
    mcps: [...group.sources],
    allSources: group.allSources,
    naming: group.naming === 'qualified' ? 'qualified' : 'auto',
    dedicatedChannel: Boolean(group.channel),
    hasExistingChannel: Boolean(group.channel),
    enabled: group.enabled,
    deniedTools: denied
  })
  editingId.value = group.id
  formNotice.value = ''
  formOpen.value = true
}

function toggleMcp(id: string): void {
  const index = draft.mcps.indexOf(id)
  if (index >= 0) draft.mcps.splice(index, 1)
  else draft.mcps.push(id)
}

function toggleGroupTool(qualified: string): void {
  const index = draft.deniedTools.indexOf(qualified)
  if (index >= 0) draft.deniedTools.splice(index, 1)
  else draft.deniedTools.push(qualified)
}

function enableAllGroupTools(): void {
  draft.deniedTools = []
}

function enableReadOnlyGroupTools(): void {
  draft.deniedTools = candidateTools.value
    .filter((item) => isHighRiskTool({ tool: item.tool }))
    .map((item) => item.qualified)
}

function disableAllGroupTools(): void {
  draft.deniedTools = candidateTools.value.map((item) => item.qualified)
}

async function submit(): Promise<void> {
  formNotice.value = ''
  const id = draft.id.trim()
  if (!editingId.value && !id) {
    formNotice.value = t('groups.err.needId')
    return
  }
  if (!editingId.value && !ID_PATTERN.test(id)) {
    formNotice.value = t('groups.err.idRule')
    return
  }
  if (!draft.allSources && draft.mcps.length === 0) {
    formNotice.value = t('groups.err.needMcp')
    return
  }

  const activeSet = new Set(candidateTools.value.map((item) => item.qualified))
  const deny = draft.deniedTools.filter((qualified) => activeSet.has(qualified))

  const payload: Record<string, unknown> = {
    name: draft.name.trim() || id,
    description: draft.description.trim() || undefined,
    sources: draft.allSources ? '*' : draft.mcps,
    naming: draft.naming,
    enabled: draft.enabled,
    tools: deny.length > 0 ? { allow: [], deny } : null
  }
  if (draft.dedicatedChannel && !draft.hasExistingChannel) {
    payload.channel = 'auto'
  } else if (!draft.dedicatedChannel && draft.hasExistingChannel) {
    payload.channel = null
  }

  saving.value = true
  try {
    if (editingId.value) {
      await center.updateEndpoint(editingId.value, payload)
    } else {
      await center.addEndpoint({ ...payload, id, transports: ['http'] })
    }
    formOpen.value = false
  } catch (cause) {
    formNotice.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    saving.value = false
  }
}

async function toggle(group: EndpointSummary): Promise<void> {
  busy.value = group.id
  try {
    await center.updateEndpoint(group.id, { enabled: !group.enabled })
  } catch (cause) {
    center.showToast(cause instanceof Error ? cause.message : String(cause))
  } finally {
    busy.value = ''
  }
}

async function rotateChannel(group: EndpointSummary): Promise<void> {
  if (!window.confirm(t('overview.rotateConfirm'))) return
  busy.value = group.id
  try {
    await center.rotateEndpointChannel(group.id)
  } catch (cause) {
    center.showToast(cause instanceof Error ? cause.message : String(cause))
  } finally {
    busy.value = ''
  }
}

async function remove(group: EndpointSummary): Promise<void> {
  const ok = confirmDelete(group.name, `${group.path}`)
  if (!ok) return
  busy.value = group.id
  try {
    await center.removeEndpoint(group.id)
  } catch (cause) {
    center.showToast(cause instanceof Error ? cause.message : String(cause))
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div class="space-y-6">
    <Card class="overflow-hidden">
      <div class="flex flex-col gap-4 border-b p-5 lg:flex-row lg:items-center lg:justify-between">
        <div class="flex gap-4">
          <div class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border bg-teal-50 text-teal-600">
            <Layers class="h-5 w-5" />
          </div>
          <div class="min-w-0">
            <h2 class="text-base font-semibold">{{ t('groups.title') }}</h2>
            <p class="mt-1 max-w-2xl text-sm text-muted-foreground">{{ t('groups.desc') }}</p>
            <p class="mt-2 text-xs text-muted-foreground">
              {{ t('groups.summary', { groups: groups.length, mcps: servers.length }) }}
            </p>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <Button size="sm" @click="openCreate">
            <Plus class="h-3.5 w-3.5" />
            {{ t('groups.create') }}
          </Button>
        </div>
      </div>

      <div v-if="groups.length === 0" class="p-10 text-center text-sm text-muted-foreground">
        {{ t('groups.empty') }}
      </div>

      <div v-else class="divide-y">
        <div
          v-for="{ group, localUrl, relayUrl, sourceBadges } in groupRows"
          :key="group.id"
          class="grid gap-4 p-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start"
        >
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <Waypoints class="h-4 w-4 shrink-0 text-muted-foreground" />
              <span class="text-sm font-semibold">{{ group.name }}</span>
              <span class="mono rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">
                {{ group.id }}
              </span>
              <span
                class="rounded-full border px-2 py-0.5 text-[10px]"
                :class="
                  group.enabled
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                "
              >
                {{ group.enabled ? t('common.enabled') : t('common.disabled') }}
              </span>
              <span class="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">
                {{ t('groups.toolCount', { count: group.toolCount }) }}
              </span>
              <span class="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">
                {{ group.naming === 'flat' ? t('groups.namingFlat') : t('groups.namingQualified') }}
              </span>
              <span
                v-if="group.channel"
                class="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] text-indigo-700"
                :title="t('groups.dedicatedChannelTooltip')"
              >
                <KeyRound class="h-2.5 w-2.5" />
                {{ t('groups.dedicatedChannel') }}
              </span>
            </div>
            <p v-if="group.description" class="mt-1.5 text-xs text-muted-foreground">{{ group.description }}</p>
            <div class="mt-2 flex flex-wrap gap-1">
              <span v-if="group.allSources" class="rounded-full border px-2 py-0.5 text-[10px] text-muted-foreground">
                {{ t('groups.allSourcesBadge', { count: group.sources.length }) }}
              </span>
              <template v-else>
                <span
                  v-for="badge in sourceBadges"
                  :key="badge.id"
                  class="mono rounded-full border px-2 py-0.5 text-[10px]"
                  :class="badge.tone"
                  :title="badge.statusTitle"
                >
                  {{ badge.label }}
                </span>
                <span v-if="group.sources.length === 0" class="text-[11px] text-muted-foreground">
                  {{ t('groups.noAvailableMcps') }}
                </span>
              </template>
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
                  @click="center.copyText(localUrl, t('common.copiedLocalUrl'))"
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
                  :title="relayUrl"
                >
                  {{ relayUrl }}
                </code>
                <Button
                  variant="ghost"
                  size="sm"
                  class="h-6 w-6 shrink-0 p-0 text-muted-foreground"
                  :title="t('mcps.copyRelay')"
                  :disabled="!group.enabled"
                  @click="center.copyText(relayUrl, t('common.copiedRelayUrl'))"
                >
                  <Copy class="h-3 w-3" />
                </Button>
              </div>
              <p class="pl-[42px] text-[11px] text-muted-foreground">
                {{ t('groups.transportHint', { transports: group.transports.join(' / '), count: group.toolCount }) }}
              </p>
              <p v-if="!relayUrl" class="pl-[42px] text-[11px] text-muted-foreground">
                {{ relayHintText }}
              </p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2 lg:justify-end">
            <label class="mr-1 flex items-center gap-2 text-xs">
              <Switch :model-value="group.enabled" :disabled="busy === group.id" @update:model-value="toggle(group)" />
              <span>{{ group.enabled ? t('common.enabled') : t('common.disabled') }}</span>
            </label>
            <Button
              v-if="group.channel"
              variant="outline"
              size="sm"
              :title="t('groups.rotateChannelTooltip')"
              :disabled="busy === group.id"
              @click="rotateChannel(group)"
            >
              <RefreshCw class="h-3.5 w-3.5" />
              {{ t('groups.rotateChannel') }}
            </Button>
            <Button variant="outline" size="sm" @click="openEdit(group)">{{ t('common.edit') }}</Button>
            <Button
              variant="outline"
              size="sm"
              class="h-8 w-8 p-0 text-muted-foreground hover:text-rose-600"
              :title="t('groups.deleteTooltip')"
              :disabled="busy === group.id"
              @click="remove(group)"
            >
              <Trash2 class="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </Card>

    <Card v-if="servers.length === 0" class="p-5 text-xs text-muted-foreground">
      {{ t('groups.noServersTip') }}
    </Card>

    <Modal
      :open="formOpen"
      :title="editingId ? t('groups.modal.editTitle', { id: editingId }) : t('groups.modal.createTitle')"
      :description="t('groups.modal.desc')"
      width="md"
      @close="formOpen = false"
    >
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('groups.form.name') }}</span>
          <input v-model="draft.name" class="field mt-1.5 text-xs" :placeholder="t('groups.form.namePlaceholder')" />
        </label>
        <label class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('groups.form.id') }}</span>
          <input
            v-model="draft.id"
            class="field mono mt-1.5 text-xs"
            :disabled="Boolean(editingId)"
            placeholder="coding"
          />
          <span class="mt-1 block text-[10px] text-muted-foreground">
            {{ editingId ? t('groups.form.idImmutable') : t('groups.form.idHint') }}
          </span>
        </label>
        <label class="block sm:col-span-2">
          <span class="text-xs font-medium text-muted-foreground">{{ t('groups.form.desc') }}</span>
          <input
            v-model="draft.description"
            class="field mt-1.5 text-xs"
            :placeholder="t('groups.form.descPlaceholder')"
          />
        </label>
        <div class="block">
          <span class="text-xs font-medium text-muted-foreground">{{ t('groups.form.naming') }}</span>
          <Select v-model="draft.naming" :options="namingOptions" class="mt-1.5" />
        </div>
        <div class="flex items-center justify-between rounded-lg border px-4 py-2.5 sm:col-span-2">
          <div>
            <p class="text-xs font-medium">{{ t('groups.form.dedicatedTitle') }}</p>
            <p class="text-[11px] text-muted-foreground">{{ t('groups.form.dedicatedDesc') }}</p>
          </div>
          <Switch v-model="draft.dedicatedChannel" />
        </div>
        <div class="flex items-center justify-between rounded-lg border px-4 py-2.5 sm:col-span-2">
          <div>
            <p class="text-xs font-medium">{{ t('groups.form.enabledTitle') }}</p>
            <p class="text-[11px] text-muted-foreground">{{ t('groups.form.enabledDesc') }}</p>
          </div>
          <Switch v-model="draft.enabled" />
        </div>
      </div>

      <div class="mt-4">
        <div class="flex items-center justify-between">
          <span class="text-xs font-medium text-muted-foreground">{{ t('groups.form.includedMcps') }}</span>
          <label class="flex items-center gap-2 text-xs">
            <Switch v-model="draft.allSources" />
            <span>{{ t('groups.form.allSourcesToggle') }}</span>
          </label>
        </div>

        <div
          v-if="draft.allSources"
          class="mt-2 rounded-lg border bg-secondary/30 px-3 py-2 text-[11px] text-muted-foreground"
        >
          {{ t('groups.form.allSourcesInfo', { count: servers.length }) }}
        </div>
        <div v-else class="mt-2 max-h-56 divide-y overflow-y-auto rounded-lg border">
          <button
            v-for="entry in servers"
            :key="entry.id"
            type="button"
            class="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-secondary/50"
            @click="toggleMcp(entry.id)"
          >
            <span
              class="flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[9px]"
              :class="
                draft.mcps.includes(entry.id) ? 'border-transparent bg-primary text-primary-foreground' : 'border-input'
              "
            >
              {{ draft.mcps.includes(entry.id) ? '✓' : '' }}
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs font-medium">{{ localizedServerName(entry) }}</span>
              <span class="mono block truncate text-[10px] text-muted-foreground">
                {{ entry.id }} · {{ t('groups.toolCount', { count: entry.endpoint?.toolCount ?? 0 }) }}
              </span>
            </span>
            <span class="shrink-0 rounded-full border px-2 py-0.5 text-[10px]" :class="mcpTone(entry.id)">
              {{ statusText(entry.state?.status) }}
            </span>
          </button>
          <p v-if="servers.length === 0" class="px-3 py-6 text-center text-[11px] text-muted-foreground">
            {{ t('groups.form.noMcps') }}
          </p>
        </div>
      </div>

      <div class="mt-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="text-xs font-medium text-muted-foreground">{{ t('groups.form.toolFilter') }}</span>
            <span v-if="candidateTools.length" class="text-[11px] text-muted-foreground">
              {{ t('groups.form.toolFilterCount', { enabled: selectedToolsCount, total: candidateTools.length }) }}
            </span>
          </div>
          <div v-if="candidateTools.length" class="flex items-center gap-1">
            <Button variant="ghost" size="sm" class="h-6 px-2 text-[11px]" @click="enableAllGroupTools">
              {{ t('mcps.detail.enableAll') }}
            </Button>
            <Button variant="ghost" size="sm" class="h-6 px-2 text-[11px]" @click="enableReadOnlyGroupTools">
              {{ t('mcps.detail.readOnlyOnly') }}
            </Button>
            <Button variant="ghost" size="sm" class="h-6 px-2 text-[11px]" @click="disableAllGroupTools">
              {{ t('mcps.detail.disableAll') }}
            </Button>
          </div>
        </div>

        <div
          v-if="candidateToolGroups.length === 0"
          class="mt-2 rounded-lg border bg-secondary/30 px-3 py-3 text-[11px] text-muted-foreground"
        >
          {{ t('groups.form.toolFilterEmpty') }}
        </div>
        <div v-else class="mt-2 max-h-56 space-y-2.5 overflow-y-auto rounded-lg border p-3">
          <div v-for="group in candidateToolGroups" :key="group.serverId">
            <p class="mb-1.5 text-[11px] font-medium text-muted-foreground">
              {{ group.serverName }} <span class="mono text-[10px]">({{ group.serverId }})</span>
            </p>
            <div class="flex flex-wrap gap-1.5">
              <button
                v-for="item in group.tools"
                :key="item.qualified"
                type="button"
                class="mono rounded border px-2 py-0.5 text-[10px] transition-colors"
                :class="
                  !deniedSet.has(item.qualified)
                    ? 'border-primary/30 bg-primary/5 text-foreground hover:bg-primary/10'
                    : 'border-dashed text-muted-foreground line-through opacity-55 hover:opacity-80'
                "
                :title="item.description"
                @click="toggleGroupTool(item.qualified)"
              >
                {{ item.tool }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <p
        v-if="formNotice"
        class="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700"
      >
        {{ formNotice }}
      </p>

      <template #footer>
        <p class="text-[11px] text-muted-foreground">{{ t('groups.modal.footer') }}</p>
        <div class="flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" @click="formOpen = false">{{ t('common.cancel') }}</Button>
          <Button size="sm" :disabled="saving" @click="submit">
            <Plus class="h-3.5 w-3.5" />
            {{ editingId ? t('common.save') : t('common.create') }}
          </Button>
        </div>
      </template>
    </Modal>
  </div>
</template>
