<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, FileUp, FolderOpen, Image as ImageIcon, Plus, Trash2, X } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Select, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import { useI18n } from '@/composables/useI18n'
import {
  createInitialFieldState,
  formatBytes,
  type Base64FieldMeta,
  type FieldDescriptor,
  type KeyValueRow
} from '@/lib/tool-debug/schema-parser'
import { getDesktopBridge } from '@/types'

defineOptions({ name: 'FieldWidget' })

const props = defineProps<{
  field: FieldDescriptor
  modelValue: unknown
  base64Meta?: Base64FieldMeta
  translateText?: (raw: string | undefined) => string | null
  error?: string
  fieldErrors?: Record<string, string>
  errorPrefix?: string
  compact?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: unknown]
  'update:base64Meta': [meta: Base64FieldMeta | undefined]
  detectedMime: [mimeType: string]
  error: [message: string]
}>()

const { t } = useI18n()
const desktopBridge = computed(() => getDesktopBridge())
const canPickFile = computed(() => typeof desktopBridge.value?.pickFile === 'function')
const canPickDir = computed(() => typeof desktopBridge.value?.pickDirectory === 'function')
const dragOver = ref(false)
// 以子对象引用本身作为折叠标识，避免删除前序元素时下标移位导致折叠状态错乱
const collapsedObjectRefs = ref<Array<Record<string, unknown>>>([])
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

watch(
  () => props.field,
  () => {
    collapsedObjectRefs.value = []
  }
)

const textValue = computed({
  get: () => String(props.modelValue ?? ''),
  set: (v: string) => emit('update:modelValue', v)
})

const boolValue = computed({
  get: () => Boolean(props.modelValue),
  set: (v: boolean) => emit('update:modelValue', v)
})

const optionalBooleanOptions = computed<SelectOption[]>(() => [
  { value: '', label: t('tools.omitOption') },
  { value: 'true', label: 'true' },
  { value: 'false', label: 'false' }
])

const enumOptions = computed<SelectOption[]>(() => [
  { value: '', label: t('tools.omitOption') },
  ...(props.field.options ?? []).map((opt) => ({ value: opt, label: opt }))
])

const kvRows = computed<KeyValueRow[]>(() =>
  Array.isArray(props.modelValue) ? (props.modelValue as KeyValueRow[]) : []
)
const stringItems = computed<string[]>(() =>
  Array.isArray(props.modelValue) ? (props.modelValue as unknown[]).map((v) => String(v ?? '')) : []
)
const objectItems = computed<Array<Record<string, unknown>>>(() =>
  Array.isArray(props.modelValue) ? (props.modelValue as Array<Record<string, unknown>>) : []
)

const typeBadge = computed(() => {
  if (props.field.widget === 'union' && props.field.unionTypes) {
    return props.field.unionTypes.join(' | ')
  }
  if (props.field.widget === 'key_value') return 'record<string, string>'
  if (props.field.widget === 'string_array') return 'string[]'
  if (props.field.widget === 'object_array') return 'object[]'
  if (props.field.widget === 'json') return 'array/object'
  return props.field.kind
})

const placeholderText = computed(() => (props.field.required ? t('common.required') : t('tools.placeholderOptional')))

const errorBorderClass = computed(() => (props.error ? 'border-rose-500 focus:border-rose-500' : ''))

function subErrorKey(idx: number, subName: string): string {
  const prefix = props.errorPrefix ? `${props.errorPrefix}.` : ''
  return `${prefix}${props.field.name}[${idx}].${subName}`
}

async function pickPath(): Promise<void> {
  const bridge = desktopBridge.value
  if (!bridge) return
  const currentVal = textValue.value.trim() || undefined
  try {
    const picked =
      props.field.widget === 'path_dir'
        ? await bridge.pickDirectory?.(currentVal)
        : await bridge.pickFile?.({ defaultPath: currentVal })
    if (picked) emit('update:modelValue', picked)
  } catch {
    // ignore cancelled dialog
  }
}

function applyFileToBase64(file: File): void {
  if (file.size > MAX_UPLOAD_BYTES) {
    emit('error', t('tools.base64.tooLarge'))
    return
  }
  emit('error', '')
  const reader = new FileReader()
  reader.onload = () => {
    const dataUri = typeof reader.result === 'string' ? reader.result : ''
    const commaIdx = dataUri.indexOf(',')
    if (!dataUri || commaIdx < 0) return
    const rawBase64 = dataUri.slice(commaIdx + 1)
    const mimeType = file.type || /^data:([^;,]+)/i.exec(dataUri)?.[1] || 'application/octet-stream'
    const asDataUri = props.base64Meta?.asDataUri ?? true
    const meta: Base64FieldMeta = {
      fileName: file.name || `clipboard.${mimeType.split('/')[1] || 'png'}`,
      mimeType,
      byteSize: file.size,
      previewUrl: mimeType.startsWith('image/') ? dataUri : undefined,
      rawBase64,
      dataUri,
      asDataUri,
      manualMode: false
    }
    emit('update:base64Meta', meta)
    emit('update:modelValue', asDataUri ? dataUri : rawBase64)
    emit('detectedMime', mimeType)
  }
  reader.readAsDataURL(file)
}

function onBase64FileChange(event: Event): void {
  const inputEl = event.target as HTMLInputElement | null
  const file = inputEl?.files?.[0]
  if (file) applyFileToBase64(file)
  if (inputEl) inputEl.value = ''
}

function onBase64Drop(event: DragEvent): void {
  dragOver.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) applyFileToBase64(file)
}

function onBase64Paste(event: ClipboardEvent): void {
  const items = event.clipboardData?.items
  if (!items) return
  for (const item of Array.from(items)) {
    if (item.kind === 'file') {
      const file = item.getAsFile()
      if (file) {
        event.preventDefault()
        applyFileToBase64(file)
        return
      }
    }
  }
}

function toggleBase64DataUri(): void {
  if (!props.base64Meta) return
  const nextAsDataUri = !props.base64Meta.asDataUri
  const nextMeta: Base64FieldMeta = { ...props.base64Meta, asDataUri: nextAsDataUri }
  emit('update:base64Meta', nextMeta)
  emit('update:modelValue', nextAsDataUri ? nextMeta.dataUri : nextMeta.rawBase64)
}

function setBase64ManualMode(manual: boolean): void {
  if (!props.base64Meta) return
  emit('update:base64Meta', { ...props.base64Meta, manualMode: manual })
}

function clearBase64(): void {
  emit('update:base64Meta', undefined)
  emit('update:modelValue', '')
}

function applySrtFile(file: File): void {
  if (file.size > 5 * 1024 * 1024) {
    emit('error', t('tools.base64.tooLarge'))
    return
  }
  emit('error', '')
  const reader = new FileReader()
  reader.onload = () => {
    if (typeof reader.result === 'string') {
      emit('update:modelValue', reader.result)
    }
  }
  reader.readAsText(file, 'utf-8')
}

function onSrtFileChange(event: Event): void {
  const inputEl = event.target as HTMLInputElement | null
  const file = inputEl?.files?.[0]
  if (file) applySrtFile(file)
  if (inputEl) inputEl.value = ''
}

function onSrtDrop(event: DragEvent): void {
  dragOver.value = false
  const file = event.dataTransfer?.files?.[0]
  if (file) applySrtFile(file)
}

// Key-value list helpers
function addKvRow(): void {
  emit('update:modelValue', [...kvRows.value, { key: '', value: '' }])
}
function updateKvRow(idx: number, patch: Partial<KeyValueRow>): void {
  const next = kvRows.value.map((row, i) => (i === idx ? { ...row, ...patch } : row))
  emit('update:modelValue', next)
}
function removeKvRow(idx: number): void {
  emit(
    'update:modelValue',
    kvRows.value.filter((_, i) => i !== idx)
  )
}

// String array helpers
function addStringItem(): void {
  emit('update:modelValue', [...stringItems.value, ''])
}
function updateStringItem(idx: number, val: string): void {
  const next = stringItems.value.map((s, i) => (i === idx ? val : s))
  emit('update:modelValue', next)
}
function removeStringItem(idx: number): void {
  emit(
    'update:modelValue',
    stringItems.value.filter((_, i) => i !== idx)
  )
}

// Object array helpers
function addObjectItem(): void {
  const fresh = props.field.itemFields ? createInitialFieldState(props.field.itemFields) : {}
  emit('update:modelValue', [...objectItems.value, fresh])
}
function updateObjectItemField(idx: number, subName: string, val: unknown): void {
  const prev = objectItems.value[idx]
  const updated = { ...prev, [subName]: val }
  if (prev && collapsedObjectRefs.value.includes(prev)) {
    collapsedObjectRefs.value = collapsedObjectRefs.value.map((refObj) => (refObj === prev ? updated : refObj))
  }
  const next = objectItems.value.map((row, i) => (i === idx ? updated : row))
  emit('update:modelValue', next)
}
function removeObjectItem(idx: number): void {
  const removed = objectItems.value[idx]
  if (removed) {
    collapsedObjectRefs.value = collapsedObjectRefs.value.filter((refObj) => refObj !== removed)
  }
  emit(
    'update:modelValue',
    objectItems.value.filter((_, i) => i !== idx)
  )
}
function isCollapsed(item: Record<string, unknown>): boolean {
  return collapsedObjectRefs.value.includes(item)
}
function toggleCollapse(item: Record<string, unknown>): void {
  if (isCollapsed(item)) {
    collapsedObjectRefs.value = collapsedObjectRefs.value.filter((refObj) => refObj !== item)
  } else {
    collapsedObjectRefs.value = [...collapsedObjectRefs.value, item]
  }
}
function objectItemSummary(item: Record<string, unknown>, idx: number): string {
  for (const key of ['name', 'id', 'text', 'path', 'voice', 'title']) {
    const val = item[key]
    if (typeof val === 'string' && val.trim()) {
      const s = val.trim()
      return `#${idx + 1} · ${s.length > 36 ? `${s.slice(0, 36)}…` : s}`
    }
  }
  return `#${idx + 1}`
}
</script>

<template>
  <div class="block">
    <div class="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
      <span class="mono text-foreground">{{ field.name }}</span>
      <span
        class="rounded px-1 py-0 text-[10px]"
        :class="field.required ? 'bg-rose-500/10 text-rose-600' : 'text-muted-foreground'"
      >
        {{ field.required ? t('common.required') : t('common.optional') }}
      </span>
      <span class="text-[10px] uppercase tracking-wide opacity-80">{{ typeBadge }}</span>
      <span v-if="field.defaultValue !== undefined && !compact" class="mono text-[10px] text-muted-foreground/75">
        = {{ String(field.defaultValue) }}
      </span>
    </div>

    <template v-if="field.description">
      <span class="mt-0.5 block text-[10px] leading-relaxed text-muted-foreground">
        {{ translateText?.(field.description) ?? field.description }}
      </span>
      <span
        v-if="translateText?.(field.description)"
        class="block text-[10px] leading-relaxed text-muted-foreground/65"
      >
        {{ field.description }}
      </span>
    </template>

    <!-- Boolean -->
    <Switch v-if="field.widget === 'boolean' && field.required" v-model="boolValue" class="mt-1.5" />
    <Select
      v-else-if="field.widget === 'boolean'"
      :model-value="textValue"
      :options="optionalBooleanOptions"
      class="mt-1.5"
      @update:model-value="emit('update:modelValue', $event ?? '')"
    />

    <!-- Enum -->
    <Select
      v-else-if="field.widget === 'enum'"
      :model-value="textValue"
      :options="enumOptions"
      class="mt-1.5"
      @update:model-value="emit('update:modelValue', $event ?? '')"
    />

    <!-- Base64 upload / drop / paste -->
    <div
      v-else-if="field.widget === 'base64'"
      class="mt-1.5 space-y-1.5"
      @dragover.prevent="dragOver = true"
      @dragleave="dragOver = false"
      @drop.prevent="onBase64Drop"
      @paste="onBase64Paste"
    >
      <div
        v-if="base64Meta && !base64Meta.manualMode"
        class="flex items-center gap-2.5 rounded-lg border bg-secondary/40 p-2"
      >
        <img
          v-if="base64Meta.previewUrl"
          :src="base64Meta.previewUrl"
          :alt="base64Meta.fileName"
          class="h-12 w-12 shrink-0 rounded border bg-background object-contain"
        />
        <div
          v-else
          class="flex h-12 w-12 shrink-0 items-center justify-center rounded border bg-background text-muted-foreground"
        >
          <ImageIcon class="h-5 w-5" />
        </div>
        <div class="min-w-0 flex-1 text-[11px]">
          <p class="truncate font-medium text-foreground">{{ base64Meta.fileName }}</p>
          <p class="text-[10px] text-muted-foreground">
            {{ base64Meta.mimeType }} · {{ formatBytes(base64Meta.byteSize) }}
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="h-6 px-2 text-[10px]"
            @click.prevent="toggleBase64DataUri"
          >
            {{ base64Meta.asDataUri ? t('tools.base64.dataUri') : t('tools.base64.raw') }}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-6 px-1.5 text-[10px]"
            @click.prevent="setBase64ManualMode(true)"
          >
            {{ t('tools.base64.manual') }}
          </Button>
          <Button type="button" variant="ghost" size="sm" class="h-6 w-6 p-0" @click.prevent="clearBase64">
            <X class="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      <div
        v-else
        tabindex="0"
        class="rounded-lg border border-dashed p-2.5 transition-colors focus:border-primary focus:outline-none"
        :class="[dragOver ? 'border-primary bg-primary/5' : 'bg-secondary/20', errorBorderClass]"
      >
        <div class="flex flex-wrap items-center gap-2">
          <label
            class="inline-flex cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 text-[11px] font-medium hover:bg-secondary"
          >
            <FileUp class="h-3.5 w-3.5" />
            {{ t('tools.base64.upload') }}
            <input type="file" class="hidden" :accept="field.accept" @change="onBase64FileChange" />
          </label>
          <span class="text-[10px] text-muted-foreground">{{ t('tools.base64.dropHint') }}</span>
          <Button
            v-if="base64Meta"
            type="button"
            variant="ghost"
            size="sm"
            class="ml-auto h-6 px-1.5 text-[10px]"
            @click.prevent="setBase64ManualMode(false)"
          >
            {{ t('tools.base64.cardMode') }}
          </Button>
        </div>
        <input v-model="textValue" class="field mono mt-2 text-xs" :placeholder="placeholderText" />
      </div>
    </div>

    <!-- SRT / VTT import -->
    <div
      v-else-if="field.widget === 'srt'"
      class="mt-1.5 space-y-1.5"
      @dragover.prevent="dragOver = true"
      @dragleave="dragOver = false"
      @drop.prevent="onSrtDrop"
    >
      <div class="flex items-center gap-2">
        <label
          class="inline-flex cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 text-[11px] font-medium hover:bg-secondary"
        >
          <FileUp class="h-3.5 w-3.5" />
          {{ t('tools.srt.import') }}
          <input type="file" class="hidden" accept=".srt,.vtt,text/plain" @change="onSrtFileChange" />
        </label>
        <span class="text-[10px] text-muted-foreground">.srt / .vtt</span>
      </div>
      <textarea
        v-model="textValue"
        rows="4"
        class="field mono text-xs"
        :class="[dragOver ? 'border-primary bg-primary/5' : '', errorBorderClass]"
        :placeholder="placeholderText"
        spellcheck="false"
      />
    </div>

    <!-- Key-Value map (Record<string, string>) -->
    <div
      v-else-if="field.widget === 'key_value'"
      class="mt-1.5 space-y-1.5 rounded-lg border bg-secondary/20 p-2"
      :class="errorBorderClass"
    >
      <div v-for="(row, idx) in kvRows" :key="idx" class="flex items-center gap-1.5">
        <input
          :value="row.key"
          class="field mono flex-1 text-xs"
          :placeholder="t('tools.form.keyPlaceholder')"
          @input="updateKvRow(idx, { key: ($event.target as HTMLInputElement).value })"
        />
        <span class="text-xs text-muted-foreground">:</span>
        <input
          :value="row.value"
          class="field mono flex-1 text-xs"
          :placeholder="t('tools.form.valuePlaceholder')"
          @input="updateKvRow(idx, { value: ($event.target as HTMLInputElement).value })"
        />
        <Button type="button" variant="ghost" size="sm" class="h-7 w-7 shrink-0 p-0" @click="removeKvRow(idx)">
          <Trash2 class="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
      </div>
      <Button type="button" variant="outline" size="sm" class="h-7 px-2 text-[11px]" @click="addKvRow">
        <Plus class="h-3 w-3" />
        {{ t('tools.form.addPair') }}
      </Button>
    </div>

    <!-- String Array -->
    <div
      v-else-if="field.widget === 'string_array'"
      class="mt-1.5 space-y-1.5 rounded-lg border bg-secondary/20 p-2"
      :class="errorBorderClass"
    >
      <div v-for="(item, idx) in stringItems" :key="idx" class="flex items-center gap-1.5">
        <span class="mono w-5 shrink-0 text-right text-[10px] text-muted-foreground">{{ idx + 1 }}</span>
        <input
          :value="item"
          class="field flex-1 text-xs"
          :placeholder="t('tools.form.valuePlaceholder')"
          @input="updateStringItem(idx, ($event.target as HTMLInputElement).value)"
        />
        <Button type="button" variant="ghost" size="sm" class="h-7 w-7 shrink-0 p-0" @click="removeStringItem(idx)">
          <Trash2 class="h-3.5 w-3.5 text-muted-foreground" />
        </Button>
      </div>
      <Button type="button" variant="outline" size="sm" class="h-7 px-2 text-[11px]" @click="addStringItem">
        <Plus class="h-3 w-3" />
        {{ t('tools.form.addItem') }}
      </Button>
    </div>

    <!-- Object Array (collapsible sub-cards) -->
    <div
      v-else-if="field.widget === 'object_array'"
      class="mt-1.5 space-y-2 rounded-lg border bg-secondary/20 p-2"
      :class="errorBorderClass"
    >
      <div v-for="(item, idx) in objectItems" :key="idx" class="rounded-md border bg-background">
        <div class="flex items-center gap-1.5 border-b px-2.5 py-1.5">
          <button
            type="button"
            class="flex flex-1 items-center gap-1 text-left text-[11px] font-medium text-foreground"
            @click="toggleCollapse(item)"
          >
            <component :is="isCollapsed(item) ? ChevronRight : ChevronDown" class="h-3.5 w-3.5 text-muted-foreground" />
            <span class="mono truncate">{{ objectItemSummary(item, idx) }}</span>
          </button>
          <Button type="button" variant="ghost" size="sm" class="h-6 w-6 shrink-0 p-0" @click="removeObjectItem(idx)">
            <Trash2 class="h-3.5 w-3.5 text-muted-foreground" />
          </Button>
        </div>
        <div v-if="!isCollapsed(item)" class="space-y-2.5 p-2.5">
          <FieldWidget
            v-for="subField in field.itemFields ?? []"
            :key="subField.name"
            :field="subField"
            :model-value="item[subField.name]"
            :translate-text="translateText"
            :error="fieldErrors?.[subErrorKey(idx, subField.name)]"
            :field-errors="fieldErrors"
            :error-prefix="`${errorPrefix ? `${errorPrefix}.` : ''}${field.name}[${idx}]`"
            compact
            @update:model-value="updateObjectItemField(idx, subField.name, $event)"
            @error="emit('error', $event)"
          />
        </div>
      </div>
      <Button type="button" variant="outline" size="sm" class="h-7 px-2 text-[11px]" @click="addObjectItem">
        <Plus class="h-3 w-3" />
        {{ t('tools.form.addItem') }}
      </Button>
    </div>

    <!-- File / Directory path picker -->
    <div
      v-else-if="(field.widget === 'path_file' && canPickFile) || (field.widget === 'path_dir' && canPickDir)"
      class="mt-1.5 flex items-center gap-1.5"
    >
      <input
        v-model="textValue"
        class="field mono flex-1 text-xs"
        :class="errorBorderClass"
        :placeholder="placeholderText"
      />
      <Button type="button" variant="outline" size="sm" class="shrink-0" @click.prevent="pickPath">
        <FolderOpen class="h-3.5 w-3.5" />
        {{ field.widget === 'path_dir' ? t('tools.pickDir') : t('tools.pickFile') }}
      </Button>
    </div>

    <!-- Path fallback without desktop bridge -->
    <input
      v-else-if="field.widget === 'path_file' || field.widget === 'path_dir'"
      v-model="textValue"
      class="field mono mt-1.5 text-xs"
      :class="errorBorderClass"
      :placeholder="placeholderText"
    />

    <!-- Textarea -->
    <textarea
      v-else-if="field.widget === 'textarea'"
      v-model="textValue"
      rows="3"
      class="field mt-1.5 text-xs"
      :class="errorBorderClass"
      :placeholder="placeholderText"
    />

    <!-- Number -->
    <input
      v-else-if="field.widget === 'number'"
      v-model="textValue"
      type="number"
      :min="field.min"
      :max="field.max"
      step="any"
      class="field mono mt-1.5 text-xs"
      :class="errorBorderClass"
      :placeholder="placeholderText"
    />

    <!-- Union (e.g. string | number) -->
    <input
      v-else-if="field.widget === 'union'"
      v-model="textValue"
      class="field mono mt-1.5 text-xs"
      :class="errorBorderClass"
      :placeholder="placeholderText"
    />

    <!-- JSON fallback -->
    <textarea
      v-else-if="field.widget === 'json'"
      v-model="textValue"
      class="field mono mt-1.5 h-20 text-xs"
      :class="errorBorderClass"
      placeholder='[1, 2] / {"k": "v"}'
      spellcheck="false"
    />

    <!-- Default text -->
    <input
      v-else
      v-model="textValue"
      class="field mt-1.5 text-xs"
      :class="errorBorderClass"
      :placeholder="placeholderText"
    />

    <p v-if="error" class="mt-1 text-[10px] text-rose-600">{{ error }}</p>
  </div>
</template>
