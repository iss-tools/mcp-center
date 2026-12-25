<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { Check, Copy, History, Pin, RotateCcw, Search, Trash2, X } from 'lucide-vue-next'
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'
import ToolResultViewer from '@/components/tools/ToolResultViewer.vue'
import { Button } from '@/components/ui/button'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { redactLongBase64 } from '@/lib/tool-debug/schema-parser'
import { extractCopyableFields, type ToolResultRecord } from '@/lib/tool-results'
import type { ToolCallResponse } from '@/types'

const props = defineProps<{
  records: readonly ToolResultRecord[]
}>()

const emit = defineEmits<{
  reuse: [record: ToolResultRecord]
  clear: []
}>()

const center = useCenter()
const { t } = useI18n()

const open = ref(false)
const pinned = ref(false)
const selectedId = ref<number | null>(null)
const fieldQuery = ref('')
const copiedKey = ref('')
const dragOffset = ref({ x: 0, y: 0 })
const dragging = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | undefined
let dragStart: { pointerX: number; pointerY: number; originX: number; originY: number } | null = null

watch(
  () => props.records,
  (list, prev) => {
    if (!list.length) {
      selectedId.value = null
      return
    }
    const prevTopId = prev?.[0]?.id
    if (!list.some((item) => item.id === selectedId.value) || (prevTopId !== undefined && list[0].id !== prevTopId)) {
      selectedId.value = list[0].id
    }
  },
  { immediate: true }
)

watch(open, (isOpen) => {
  if (isOpen) {
    dragOffset.value = { x: 0, y: 0 }
    if (props.records.length && !props.records.some((item) => item.id === selectedId.value)) {
      selectedId.value = props.records[0].id
    }
  } else {
    stopDragging()
  }
})

const dragStyle = computed(() =>
  dragOffset.value.x !== 0 || dragOffset.value.y !== 0
    ? { position: 'relative' as const, left: `${dragOffset.value.x}px`, top: `${dragOffset.value.y}px` }
    : undefined
)

const apiBase = computed(() => center.status.value?.localApi ?? window.location.origin)

const activeRecord = computed(() => {
  if (!props.records.length) return undefined
  return props.records.find((item) => item.id === selectedId.value) ?? props.records[0]
})

const activeCallResponse = computed<ToolCallResponse | null>(() => {
  const rec = activeRecord.value
  if (!rec) return null
  return {
    ok: rec.ok,
    durationMs: rec.durationMs,
    target: rec.target.startsWith('/mcp/')
      ? { endpoint: rec.target.slice(5), tool: rec.tool }
      : { server: rec.target, tool: rec.tool, qualified: rec.tool },
    result: rec.rawResult
  }
})

const copyableFields = computed(() => {
  if (!activeRecord.value) return []
  return extractCopyableFields(activeRecord.value)
})

const filteredFields = computed(() => {
  const q = fieldQuery.value.trim().toLowerCase()
  if (!q) return copyableFields.value
  return copyableFields.value.filter(
    (item) => item.path.toLowerCase().includes(q) || item.preview.toLowerCase().includes(q)
  )
})

function pretty(text: string, redact = false): string {
  try {
    const parsed = JSON.parse(text)
    return JSON.stringify(redact ? redactLongBase64(parsed) : parsed, null, 2)
  } catch {
    return text
  }
}

const formattedOutput = computed(() => {
  if (!activeRecord.value) return ''
  if (activeRecord.value.text.trim()) return pretty(activeRecord.value.text)
  return JSON.stringify(activeRecord.value.rawResult, null, 2)
})

const formattedArgs = computed(() => {
  if (!activeRecord.value) return '{}'
  return pretty(activeRecord.value.args)
})

const displayArgs = computed(() => {
  if (!activeRecord.value) return '{}'
  return pretty(activeRecord.value.args, true)
})

function selectRecord(id: number): void {
  selectedId.value = id
  fieldQuery.value = ''
}

function markCopied(key: string): void {
  copiedKey.value = key
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    if (copiedKey.value === key) copiedKey.value = ''
  }, 1400)
}

function copyOutput(): void {
  if (!activeRecord.value) return
  center.copyText(formattedOutput.value, t('common.copiedResult'))
  markCopied('__output__')
}

function copyArgs(): void {
  if (!activeRecord.value) return
  center.copyText(formattedArgs.value, t('common.copied'))
  markCopied('__args__')
}

function copyFieldValue(path: string, value: string): void {
  center.copyText(value, t('common.copied'))
  markCopied(path)
}

function handleReuse(): void {
  if (!activeRecord.value) return
  emit('reuse', activeRecord.value)
  if (!pinned.value) open.value = false
}

function handleClear(): void {
  emit('clear')
  if (!pinned.value) open.value = false
}

function onPointerMove(event: PointerEvent): void {
  if (!dragStart) return
  dragOffset.value = {
    x: Math.round(dragStart.originX + (event.clientX - dragStart.pointerX)),
    y: Math.round(dragStart.originY + (event.clientY - dragStart.pointerY))
  }
}

function stopDragging(): void {
  if (!dragStart && !dragging.value) return
  dragStart = null
  dragging.value = false
  if (typeof window !== 'undefined') {
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', stopDragging)
    window.removeEventListener('pointercancel', stopDragging)
  }
}

function startDragging(event: PointerEvent): void {
  if (event.button !== 0) return
  const target = event.target as HTMLElement | null
  if (target?.closest('button, a, input, textarea, select')) return
  dragStart = {
    pointerX: event.clientX,
    pointerY: event.clientY,
    originX: dragOffset.value.x,
    originY: dragOffset.value.y
  }
  dragging.value = true
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', stopDragging)
  window.addEventListener('pointercancel', stopDragging)
}

function preventWhenPinned(event: Event): void {
  if (pinned.value) event.preventDefault()
}

onUnmounted(() => {
  stopDragging()
  if (copiedTimer) clearTimeout(copiedTimer)
})
</script>

<template>
  <PopoverRoot v-model:open="open" :modal="false">
    <PopoverTrigger as-child>
      <Button :variant="open ? 'default' : 'outline'" size="sm">
        <History class="h-3.5 w-3.5" />
        {{ t('tools.results.trigger') }}
        <span
          v-if="records.length"
          class="ml-0.5 rounded-full px-1.5 py-0.2 text-[10px] font-medium"
          :class="open ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-secondary text-foreground'"
        >
          {{ records.length }}
        </span>
      </Button>
    </PopoverTrigger>

    <PopoverPortal>
      <PopoverContent
        side="bottom"
        align="end"
        :side-offset="8"
        :collision-padding="12"
        :style="dragStyle"
        class="mcp-center-ui z-[70] flex max-h-[min(480px,calc(100vh-140px))] w-[min(780px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border bg-card text-foreground shadow-xl outline-none"
        @interact-outside="preventWhenPinned"
        @focus-outside="preventWhenPinned"
        @escape-key-down="preventWhenPinned"
      >
        <div
          class="flex shrink-0 select-none items-center gap-2 border-b bg-secondary/40 px-2.5 py-1.5"
          :class="dragging ? 'cursor-grabbing' : 'cursor-grab'"
          @pointerdown="startDragging"
        >
          <div class="flex min-w-0 items-center gap-1.5">
            <History class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <span class="shrink-0 text-xs font-medium">{{ t('tools.results.title') }}</span>
            <span v-if="records.length" class="shrink-0 text-[10px] text-muted-foreground">({{ records.length }})</span>
            <template v-if="activeRecord">
              <span class="h-3 w-px shrink-0 bg-border" />
              <span class="mono truncate text-[11px] font-medium text-foreground">{{ activeRecord.tool }}</span>
              <span class="mono hidden shrink-0 text-[10px] text-muted-foreground md:inline">
                {{ activeRecord.target }} · {{ activeRecord.durationMs }}ms
              </span>
            </template>
          </div>

          <div class="ml-auto flex shrink-0 items-center gap-1" @pointerdown.stop>
            <template v-if="activeRecord">
              <Button variant="outline" size="sm" class="h-6 px-2 text-[10px]" @click="handleReuse">
                <RotateCcw class="h-3 w-3" />
                {{ t('tools.historyReuse') }}
              </Button>
              <Button variant="outline" size="sm" class="h-6 px-2 text-[10px]" @click="copyOutput">
                <component :is="copiedKey === '__output__' ? Check : Copy" class="h-3 w-3" />
                {{ copiedKey === '__output__' ? t('common.copied') : t('tools.results.copyAll') }}
              </Button>
            </template>
            <Button
              v-if="records.length"
              variant="ghost"
              size="sm"
              class="h-6 w-6 p-0 text-muted-foreground hover:text-rose-600"
              :title="t('common.clear')"
              :aria-label="t('common.clear')"
              @click="handleClear"
            >
              <Trash2 class="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              class="h-6 w-6 p-0"
              :class="pinned ? 'bg-primary/15 text-primary' : 'text-muted-foreground'"
              :title="pinned ? t('tools.results.unpin') : t('tools.results.pin')"
              :aria-label="pinned ? t('tools.results.unpin') : t('tools.results.pin')"
              :aria-pressed="pinned"
              @click="pinned = !pinned"
            >
              <Pin class="h-3.5 w-3.5 transition-transform" :class="pinned ? 'rotate-45 fill-current' : ''" />
            </Button>
            <Button variant="ghost" size="sm" class="h-6 w-6 p-0 text-muted-foreground" @click="open = false">
              <X class="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        <div v-if="!records.length" class="p-6 text-center text-xs text-muted-foreground">
          {{ t('tools.results.empty') }}
        </div>

        <div v-else class="grid min-h-0 flex-1 sm:grid-cols-[190px_minmax(0,1fr)]">
          <div class="min-h-0 overflow-y-auto border-b bg-card p-1.5 sm:border-r sm:border-b-0">
            <button
              v-for="item in records"
              :key="item.id"
              type="button"
              class="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors"
              :class="
                activeRecord?.id === item.id
                  ? 'bg-primary/10 text-foreground'
                  : 'text-muted-foreground hover:bg-secondary'
              "
              @click="selectRecord(item.id)"
            >
              <div class="flex items-center gap-1.5">
                <span class="h-1.5 w-1.5 shrink-0 rounded-full" :class="item.ok ? 'bg-emerald-500' : 'bg-amber-500'" />
                <span class="mono truncate text-[11px] font-medium text-foreground">{{ item.tool }}</span>
              </div>
              <div class="flex items-center justify-between gap-1 pl-3 text-[10px] text-muted-foreground">
                <span class="mono truncate">{{ item.at }}</span>
                <span class="shrink-0">{{ item.durationMs }}ms</span>
              </div>
            </button>
          </div>

          <div v-if="activeRecord" class="min-h-0 min-w-0 space-y-3 overflow-y-auto bg-card p-3">
            <ToolResultViewer v-if="activeCallResponse" :result="activeCallResponse" :api-base="apiBase" compact />

            <div>
              <div class="mb-1 flex items-center justify-between gap-2">
                <span class="text-[10px] font-medium text-muted-foreground">{{ t('tools.results.tabArgs') }}</span>
                <Button variant="ghost" size="sm" class="h-5 px-1.5 text-[10px]" @click="copyArgs">
                  <component :is="copiedKey === '__args__' ? Check : Copy" class="h-3 w-3" />
                  {{ copiedKey === '__args__' ? t('common.copied') : t('common.copy') }}
                </Button>
              </div>
              <pre
                class="mono select-text overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-secondary/45 p-2 text-[11px] leading-[1.45]"
                >{{ displayArgs }}</pre>
            </div>

            <details v-if="copyableFields.length" class="rounded-lg border bg-background/60 p-2">
              <summary class="cursor-pointer select-none text-[11px] font-medium text-muted-foreground">
                {{ t('tools.results.tabFields', { count: copyableFields.length }) }}
              </summary>
              <div class="mt-2 space-y-1.5">
                <div class="flex h-7 items-center gap-1.5 rounded-md border bg-background px-2">
                  <Search class="h-3 w-3 shrink-0 text-muted-foreground" />
                  <input
                    v-model="fieldQuery"
                    type="text"
                    class="w-full bg-transparent text-[11px] outline-none"
                    :placeholder="t('tools.results.searchFields')"
                  />
                </div>
                <div class="max-h-44 divide-y overflow-y-auto rounded-md border bg-background">
                  <div
                    v-for="field in filteredFields"
                    :key="field.path"
                    class="flex items-center gap-2 px-2 py-1 hover:bg-secondary/40"
                  >
                    <div class="min-w-0 flex-1">
                      <p class="mono truncate text-[10px] font-medium text-muted-foreground">{{ field.path }}</p>
                      <p class="mono truncate text-[11px] text-foreground" :title="field.copyValue">
                        {{ field.preview }}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      class="h-6 shrink-0 px-1.5 text-[10px]"
                      @click="copyFieldValue(field.path, field.copyValue)"
                    >
                      <component :is="copiedKey === field.path ? Check : Copy" class="h-3 w-3" />
                      {{ copiedKey === field.path ? t('common.copied') : t('common.copy') }}
                    </Button>
                  </div>
                  <p v-if="!filteredFields.length" class="p-3 text-center text-[11px] text-muted-foreground">
                    {{ t('tools.results.noMatchFields') }}
                  </p>
                </div>
              </div>
            </details>
          </div>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
