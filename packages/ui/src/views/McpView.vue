<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref } from 'vue'
import { Boxes, Info, KeyRound, Pencil, Plug, Plus, RefreshCw, Trash2 } from 'lucide-vue-next'
import McpDetailModal from '@/components/mcp/McpDetailModal.vue'
import McpFormModal from '@/components/mcp/McpFormModal.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { confirmDelete } from '@/lib/confirm'
import { localizedServerDesc, localizedServerName } from '@/lib/i18n-entities'
import {
  isServerActive,
  serverSourceOf,
  serverStatusText,
  serverStatusTone,
  serverTransportLabel,
  serverTransportTone
} from '@/lib/mcp-status'
import { getDesktopBridge, type ServerEntry } from '@/types'

const AccessGuide = defineAsyncComponent(() => import('@/components/AccessGuide.vue'))

const center = useCenter()
const { t } = useI18n()
const servers = center.servers

const readyCount = computed(() => servers.value.filter((item) => item.state?.status === 'ready').length)
const enabledCount = computed(() => servers.value.filter((item) => isServerActive(item)).length)

function visibleTags(entry: ServerEntry): string[] {
  return (entry.tags ?? []).filter((tag) => tag !== 'builtin')
}

const serverRows = computed(() =>
  servers.value.map((entry) => ({
    entry,
    active: isServerActive(entry),
    source: serverSourceOf(t, entry),
    tags: visibleTags(entry)
  }))
)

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

async function startOAuth(entry: ServerEntry): Promise<void> {
  busy.value = entry.id
  notice.value = ''
  try {
    const res = await center.api.startServerOAuth(entry.id)
    if (res.authUrl) {
      const desktop = getDesktopBridge()
      if (desktop?.openExternal) await desktop.openExternal(res.authUrl)
      else window.open(res.authUrl, '_blank', 'noopener,noreferrer')
    } else {
      await center.refreshServers()
    }
  } catch (cause) {
    fail(cause, String(cause))
  } finally {
    busy.value = ''
  }
}

async function revokeOAuth(entry: ServerEntry): Promise<void> {
  busy.value = entry.id
  notice.value = ''
  try {
    await center.api.revokeServerOAuth(entry.id)
    await center.refreshServers()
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

const formOpen = ref(false)
const editingEntry = ref<ServerEntry | undefined>(undefined)
const guideOpen = ref(false)
const guideEndpointId = ref('')
const detailId = ref('')
const detailOpen = ref(false)

const detail = computed(() => servers.value.find((item) => item.id === detailId.value))

function openAdd(): void {
  editingEntry.value = undefined
  formOpen.value = true
}

function openEdit(entry: ServerEntry): void {
  editingEntry.value = entry
  detailOpen.value = false
  formOpen.value = true
}

function openDetail(entry: ServerEntry): void {
  detailId.value = entry.id
  detailOpen.value = true
}

function openConnect(entry: ServerEntry): void {
  guideEndpointId.value = entry.id
  guideOpen.value = true
}

function onOAuthMessage(event: MessageEvent): void {
  if (event.data && typeof event.data === 'object' && event.data.type === 'mcp-center-oauth-done') {
    void center.refreshServers()
  }
}

onMounted(() => {
  void center.refreshServers()
  window.addEventListener('message', onOAuthMessage)
})

onBeforeUnmount(() => {
  window.removeEventListener('message', onOAuthMessage)
})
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
          v-for="{ entry, active, source, tags } in serverRows"
          :key="entry.id"
          class="grid gap-4 p-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center"
        >
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-semibold">{{ localizedServerName(entry) }}</span>
              <span
                class="mono rounded-full border px-2 py-0.5 text-[10px]"
                :class="serverTransportTone(entry.transport)"
              >
                {{ serverTransportLabel(t, entry.transport) }}
              </span>
              <code class="mono rounded bg-secondary/70 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                /mcp/{{ entry.id }}
              </code>
              <span
                v-if="entry.exitAuth?.mode === 'required'"
                class="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] text-amber-700"
              >
                {{ t('groups.auth.requiredBadge') }}
              </span>
              <span
                v-else-if="entry.exitAuth?.mode === 'none'"
                class="rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] text-rose-700"
              >
                {{ t('groups.auth.noneBadge') }}
              </span>
              <span class="rounded-full border px-2 py-0.5 text-[10px]" :class="serverStatusTone(entry.state?.status)">
                {{ serverStatusText(t, entry.state?.status) }}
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
            <Button
              v-if="entry.auth?.type === 'oauth' || entry.state?.status === 'auth_required'"
              :variant="entry.state?.status === 'auth_required' ? 'default' : 'outline'"
              size="sm"
              :disabled="busy === entry.id"
              @click="startOAuth(entry)"
            >
              <KeyRound class="h-3.5 w-3.5" />
              {{ entry.state?.status === 'ready' ? t('mcps.auth.reauthorize') : t('mcps.auth.authorize') }}
            </Button>
            <Button
              v-if="entry.auth?.type === 'oauth' && entry.state?.status === 'ready'"
              variant="outline"
              size="sm"
              :disabled="busy === entry.id"
              @click="revokeOAuth(entry)"
            >
              {{ t('mcps.auth.revoke') }}
            </Button>
            <Button variant="outline" size="sm" @click="openConnect(entry)">
              <Plug class="h-3.5 w-3.5" />
              {{ t('common.connect') }}
            </Button>
            <Button variant="outline" size="sm" @click="openDetail(entry)">
              <Info class="h-3.5 w-3.5" />
              {{ t('common.detail') }}
            </Button>
            <Button variant="outline" size="sm" :title="t('mcps.editTooltip')" @click="openEdit(entry)">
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

    <McpFormModal :open="formOpen" :editing-entry="editingEntry" @close="formOpen = false" />

    <McpDetailModal
      :open="detailOpen"
      :detail="detail"
      :busy-id="busy"
      @close="detailOpen = false"
      @edit="openEdit"
      @remove="remove"
    />

    <AccessGuide v-if="guideOpen" :open="guideOpen" :endpoint-id="guideEndpointId" @close="guideOpen = false" />
  </div>
</template>
