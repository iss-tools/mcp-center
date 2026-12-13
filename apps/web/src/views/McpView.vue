<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'
import { BookOpen, Boxes, Copy, Info, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-vue-next'
import McpDetailModal from '@/components/mcp/McpDetailModal.vue'
import McpFormModal from '@/components/mcp/McpFormModal.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import Switch from '@/components/ui/switch/Switch.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { addressesFor, relayBase, relayHint } from '@/lib/addresses'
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
import type { ServerEntry } from '@/types'

const AccessGuide = defineAsyncComponent(() => import('@/components/AccessGuide.vue'))

const center = useCenter()
const { t } = useI18n()
const servers = center.servers
const status = computed(() => center.status.value ?? undefined)

const readyCount = computed(() => servers.value.filter((item) => item.state?.status === 'ready').length)
const enabledCount = computed(() => servers.value.filter((item) => isServerActive(item)).length)

function visibleTags(entry: ServerEntry): string[] {
  return (entry.tags ?? []).filter((tag) => tag !== 'builtin')
}

function editable(entry: ServerEntry): boolean {
  return entry.transport !== 'builtin'
}

const relayPublic = computed(() => Boolean(relayBase(status.value)?.public))
const relayHintText = computed(() => relayHint(status.value))

const serverRows = computed(() =>
  servers.value.map((entry) => {
    const addrs = addressesFor(status.value, entry.id)
    return {
      entry,
      active: isServerActive(entry),
      source: serverSourceOf(t, entry),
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

const formOpen = ref(false)
const editingEntry = ref<ServerEntry | undefined>(undefined)
const guideOpen = ref(false)
const detailId = ref('')
const detailOpen = ref(false)

const detail = computed(() => servers.value.find((item) => item.id === detailId.value))

function openAdd(): void {
  editingEntry.value = undefined
  formOpen.value = true
}

function openEdit(entry: ServerEntry): void {
  if (!editable(entry)) return
  editingEntry.value = entry
  detailOpen.value = false
  formOpen.value = true
}

function openDetail(entry: ServerEntry): void {
  detailId.value = entry.id
  detailOpen.value = true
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
              <span
                class="mono rounded-full border px-2 py-0.5 text-[10px]"
                :class="serverTransportTone(entry.transport)"
              >
                {{ serverTransportLabel(t, entry.transport) }}
              </span>
              <span class="mono text-[10px] text-muted-foreground">{{ entry.id }}</span>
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

    <McpFormModal :open="formOpen" :editing-entry="editingEntry" @close="formOpen = false" />

    <McpDetailModal
      :open="detailOpen"
      :detail="detail"
      :busy-id="busy"
      @close="detailOpen = false"
      @edit="openEdit"
      @remove="remove"
    />

    <AccessGuide v-if="guideOpen" :open="guideOpen" @close="guideOpen = false" />
  </div>
</template>
