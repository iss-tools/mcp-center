<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { AlertTriangle, Code2, Eye, EyeOff, List, Plus, Trash2 } from 'lucide-vue-next'
import { useI18n } from '@/composables/useI18n'

interface KvRow {
  _id: number
  key: string
  value: string
  revealed: boolean
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    label: string
    keyPlaceholder?: string
    valuePlaceholder?: string
    jsonPlaceholder?: string
    presets?: string[]
  }>(),
  {
    keyPlaceholder: 'KEY',
    valuePlaceholder: 'value',
    jsonPlaceholder: '{"KEY":"value"}',
    presets: () => []
  }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
}>()

const { t } = useI18n()

const SECRET_KEY_RE = /(key|token|secret|password|passwd|auth|authorization|credential|bearer|cookie|api[-_]?key)/i

let nextRowId = 1

const mode = ref<'form' | 'json'>('form')
const rows = ref<KvRow[]>([])
const parseError = ref('')
let lastEmitted = props.modelValue

function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key.trim())
}

function tryParseJsonObject(text: string): { ok: true; data: Record<string, string> } | { ok: false; error: string } {
  const trimmed = text.trim()
  if (!trimmed) return { ok: true, data: {} }
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: t('mcps.err.jsonObject', { label: props.label }) }
    }
    const data: Record<string, string> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      data[k] = v === null || v === undefined ? '' : String(v)
    }
    return { ok: true, data }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

function syncFromModel(text: string): void {
  const result = tryParseJsonObject(text)
  if (!result.ok) {
    parseError.value = result.error
    return
  }
  parseError.value = ''
  const entries = Object.entries(result.data)
  rows.value = entries.map(([key, value]) => ({
    _id: nextRowId++,
    key,
    value,
    revealed: false
  }))
}

syncFromModel(props.modelValue)

watch(
  () => props.modelValue,
  (val) => {
    if (val === lastEmitted) return
    lastEmitted = val
    syncFromModel(val)
    if (parseError.value) {
      mode.value = 'json'
    }
  }
)

function emitFromRows(): void {
  const obj: Record<string, string> = {}
  for (const row of rows.value) {
    const key = row.key.trim()
    if (!key) continue
    obj[key] = row.value
  }
  const serialized = Object.keys(obj).length ? JSON.stringify(obj, null, 2) : ''
  lastEmitted = serialized
  parseError.value = ''
  emit('update:modelValue', serialized)
}

function addRow(key = '', value = ''): void {
  rows.value.push({ _id: nextRowId++, key, value, revealed: false })
  if (key.trim()) emitFromRows()
}

function removeRow(id: number): void {
  rows.value = rows.value.filter((row) => row._id !== id)
  emitFromRows()
}

function updateRowKey(row: KvRow, value: string): void {
  row.key = value
  emitFromRows()
}

function updateRowValue(row: KvRow, value: string): void {
  row.value = value
  emitFromRows()
}

function toggleReveal(row: KvRow): void {
  row.revealed = !row.revealed
}

function switchMode(next: 'form' | 'json'): void {
  if (next === mode.value) return
  if (next === 'form') {
    const result = tryParseJsonObject(props.modelValue)
    if (!result.ok) {
      parseError.value = result.error
      return
    }
    syncFromModel(props.modelValue)
  }
  mode.value = next
}

function onJsonInput(event: Event): void {
  const value = (event.target as HTMLTextAreaElement).value
  lastEmitted = value
  emit('update:modelValue', value)
  const result = tryParseJsonObject(value)
  parseError.value = result.ok ? '' : result.error
}

function parseEnvLines(text: string): Array<[string, string]> | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
  if (!lines.length) return null
  const pairs: Array<[string, string]> = []
  for (const line of lines) {
    const stripped = line.replace(/^export\s+/, '')
    const eqIdx = stripped.indexOf('=')
    if (eqIdx <= 0) return null
    const key = stripped.slice(0, eqIdx).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) return null
    let val = stripped.slice(eqIdx + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    pairs.push([key, val])
  }
  return pairs.length ? pairs : null
}

function applyParsedPairs(pairs: Array<[string, string]>, targetIdx: number): void {
  const byKey = new Map<string, KvRow>()
  for (const row of rows.value) {
    const k = row.key.trim()
    if (k) byKey.set(k, row)
  }
  const replaceTarget = rows.value[targetIdx] && !rows.value[targetIdx].key.trim() && !rows.value[targetIdx].value
  if (replaceTarget) {
    rows.value.splice(targetIdx, 1)
  }
  for (const [k, v] of pairs) {
    const existing = byKey.get(k)
    if (existing) {
      existing.value = v
    } else {
      const nextRow: KvRow = { _id: nextRowId++, key: k, value: v, revealed: false }
      rows.value.push(nextRow)
      byKey.set(k, nextRow)
    }
  }
  emitFromRows()
}

function onKeyPaste(event: ClipboardEvent, idx: number): void {
  const raw = event.clipboardData?.getData('text') ?? ''
  const trimmed = raw.trim()
  if (!trimmed) return

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const result = tryParseJsonObject(trimmed)
    if (result.ok) {
      const pairs = Object.entries(result.data)
      if (pairs.length) {
        event.preventDefault()
        applyParsedPairs(pairs, idx)
        return
      }
    }
  }

  if (trimmed.includes('=') && (trimmed.includes('\n') || !rows.value[idx]?.value)) {
    const pairs = parseEnvLines(trimmed)
    if (pairs) {
      event.preventDefault()
      applyParsedPairs(pairs, idx)
    }
  }
}

const existingKeys = computed(() => new Set(rows.value.map((r) => r.key.trim()).filter(Boolean)))
const availablePresets = computed(() => props.presets.filter((key) => !existingKeys.value.has(key)))
</script>

<template>
  <div class="block sm:col-span-2">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-medium text-muted-foreground">{{ label }}</span>
      <div class="inline-flex rounded-md border p-0.5 text-[11px]">
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors"
          :class="mode === 'form' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'"
          @click="switchMode('form')"
        >
          <List class="h-3 w-3" />
          {{ t('mcps.kv.form') }}
        </button>
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors"
          :class="mode === 'json' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'"
          @click="switchMode('json')"
        >
          <Code2 class="h-3 w-3" />
          JSON
        </button>
      </div>
    </div>

    <div v-if="mode === 'form'" class="mt-1.5 rounded-lg border bg-background/50 p-2">
      <div v-if="rows.length" class="space-y-1.5">
        <div
          v-for="(row, idx) in rows"
          :key="row._id"
          class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-1.5"
        >
          <input
            :value="row.key"
            class="field mono h-8 text-xs"
            :placeholder="keyPlaceholder"
            spellcheck="false"
            @input="updateRowKey(row, ($event.target as HTMLInputElement).value)"
            @paste="onKeyPaste($event, idx)"
          />
          <div class="relative min-w-0">
            <input
              :value="row.value"
              :type="isSecretKey(row.key) && !row.revealed ? 'password' : 'text'"
              class="field mono h-8 w-full text-xs"
              :class="isSecretKey(row.key) ? 'pr-8' : ''"
              :placeholder="valuePlaceholder"
              spellcheck="false"
              @input="updateRowValue(row, ($event.target as HTMLInputElement).value)"
            />
            <button
              v-if="isSecretKey(row.key)"
              type="button"
              class="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
              :title="row.revealed ? t('mcps.kv.hide') : t('mcps.kv.show')"
              @click="toggleReveal(row)"
            >
              <EyeOff v-if="row.revealed" class="h-3.5 w-3.5" />
              <Eye v-else class="h-3.5 w-3.5" />
            </button>
          </div>
          <button
            type="button"
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border text-muted-foreground transition-colors hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
            :title="t('common.remove')"
            @click="removeRow(row._id)"
          >
            <Trash2 class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <p v-else class="px-1 py-1.5 text-[11px] text-muted-foreground">
        {{ t('mcps.kv.emptyHint') }}
      </p>

      <div class="mt-2 flex flex-wrap items-center gap-1.5 border-t pt-2">
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-secondary"
          @click="addRow()"
        >
          <Plus class="h-3 w-3" />
          {{ t('mcps.kv.add') }}
        </button>

        <template v-if="availablePresets.length">
          <button
            v-for="preset in availablePresets"
            :key="preset"
            type="button"
            class="mono inline-flex items-center gap-0.5 rounded-full border border-dashed px-2 py-0.5 text-[10px] text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
            @click="addRow(preset)"
          >
            + {{ preset }}
          </button>
        </template>
      </div>
    </div>

    <template v-else>
      <textarea
        :value="modelValue"
        class="field mono mt-1.5 h-24 text-xs"
        :placeholder="jsonPlaceholder"
        spellcheck="false"
        @input="onJsonInput"
      />
    </template>

    <p v-if="parseError" class="mt-1 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
      <AlertTriangle class="h-3 w-3 shrink-0" />
      {{ parseError }}
    </p>
  </div>
</template>
