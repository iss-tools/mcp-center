<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, Code2, RotateCcw, Wand2 } from 'lucide-vue-next'
import FieldWidget from '@/components/tools/widgets/FieldWidget.vue'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/composables/useI18n'
import {
  buildArgsFromState,
  createExampleFieldState,
  createInitialFieldState,
  hydrateStateFromArgs,
  parseInputSchema,
  redactLongBase64,
  type Base64FieldMeta,
  type FieldDescriptor
} from '@/lib/tool-debug/schema-parser'
import type { CatalogTool } from '@/types'

const props = defineProps<{
  tool: CatalogTool
  translateText?: (raw: string | undefined) => string | null
}>()

const emit = defineEmits<{
  error: [message: string]
}>()

const { t } = useI18n()

const editor = ref<'form' | 'json'>('form')
const argsText = ref('{}')
const fieldState = ref<Record<string, unknown>>({})
const fieldErrors = ref<Record<string, string>>({})
const base64Metas = ref<Record<string, Base64FieldMeta | undefined>>({})
const showOptional = ref(false)

const fields = computed<FieldDescriptor[]>(() => parseInputSchema(props.tool.inputSchema))
const requiredFields = computed(() => fields.value.filter((f) => f.required))
const optionalFields = computed(() => fields.value.filter((f) => !f.required))
const shouldGroupOptional = computed(
  () => fields.value.length > 5 && requiredFields.value.length > 0 && optionalFields.value.length > 0
)

const filledOptionalCount = computed(() => {
  let count = 0
  for (const field of optionalFields.value) {
    const val = fieldState.value[field.name]
    if (Array.isArray(val)) {
      if (val.length > 0) count += 1
    } else if (typeof val === 'boolean') {
      count += 1
    } else if (String(val ?? '').trim() !== '') {
      count += 1
    }
  }
  return count
})

const outputSchemaJson = computed(() => {
  if (!props.tool.outputSchema || typeof props.tool.outputSchema !== 'object') return ''
  try {
    return JSON.stringify(props.tool.outputSchema, null, 2)
  } catch {
    return ''
  }
})

function resetForTool(): void {
  fieldState.value = createInitialFieldState(fields.value)
  fieldErrors.value = {}
  base64Metas.value = {}
  editor.value = 'form'
  argsText.value = '{}'
  showOptional.value = false
  emit('error', '')
}

watch(
  () => props.tool.qualified,
  () => resetForTool(),
  { immediate: true }
)

function buildErrorMessages() {
  return {
    required: (name: string) => t('tools.err.required', { name }),
    number: (name: string) => t('tools.err.number', { name }),
    validJson: (name: string) => t('tools.err.validJson', { name })
  }
}

function fillExample(): void {
  const exampleState = createExampleFieldState(fields.value)
  fieldState.value = exampleState
  fieldErrors.value = {}
  base64Metas.value = {}
  if (filledOptionalCount.value > 0) showOptional.value = true
  if (editor.value === 'json') {
    const { args } = buildArgsFromState(fields.value, exampleState, buildErrorMessages())
    if (args) argsText.value = JSON.stringify(args, null, 2)
  }
  emit('error', '')
}

function switchEditor(next: 'form' | 'json'): void {
  if (editor.value === next) return
  if (next === 'json') {
    const { args } = buildArgsFromState(fields.value, fieldState.value, buildErrorMessages())
    if (args) {
      argsText.value = JSON.stringify(args, null, 2)
    }
    fieldErrors.value = {}
    emit('error', '')
    editor.value = 'json'
    return
  }

  // json -> form 双向回填
  const raw = argsText.value.trim() || '{}'
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      emit('error', t('tools.err.jsonObject'))
      return
    }
    fieldState.value = hydrateStateFromArgs(fields.value, parsed as Record<string, unknown>)
    fieldErrors.value = {}
    base64Metas.value = {}
    if (filledOptionalCount.value > 0) showOptional.value = true
    emit('error', '')
    editor.value = 'form'
  } catch (cause) {
    emit('error', t('tools.err.jsonParse', { error: cause instanceof Error ? cause.message : String(cause) }))
  }
}

function updateFieldValue(name: string, val: unknown): void {
  fieldState.value = { ...fieldState.value, [name]: val }
  if (fieldErrors.value[name] || Object.keys(fieldErrors.value).some((k) => k.startsWith(`${name}[`))) {
    const next = { ...fieldErrors.value }
    delete next[name]
    for (const k of Object.keys(next)) {
      if (k.startsWith(`${name}[`)) delete next[k]
    }
    fieldErrors.value = next
  }
}

function updateBase64Meta(name: string, meta: Base64FieldMeta | undefined): void {
  base64Metas.value = { ...base64Metas.value, [name]: meta }
}

function onDetectedMime(mimeType: string): void {
  const mimeField = fields.value.find((f) => /^mime_?type$/i.test(f.name))
  if (mimeField && !String(fieldState.value[mimeField.name] ?? '').trim()) {
    updateFieldValue(mimeField.name, mimeType)
  }
}

function collectArgs(): { args: Record<string, unknown> | null; error: string } {
  if (editor.value === 'json') {
    fieldErrors.value = {}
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
  const built = buildArgsFromState(fields.value, fieldState.value, buildErrorMessages())
  fieldErrors.value = built.fieldErrors
  if (built.error && optionalFields.value.some((f) => Boolean(built.fieldErrors[f.name]))) {
    showOptional.value = true
  }
  return { args: built.args, error: built.error }
}

function previewArgs(): Record<string, unknown> {
  if (editor.value === 'json') {
    try {
      const parsed = JSON.parse(argsText.value.trim() || '{}')
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return (redactLongBase64(parsed) as Record<string, unknown>) ?? {}
      }
    } catch {
      return {}
    }
  }
  const built = buildArgsFromState(fields.value, fieldState.value, buildErrorMessages())
  return (redactLongBase64(built.args ?? {}) as Record<string, unknown>) ?? {}
}

function applyExternalArgs(argsJson: string): void {
  argsText.value = argsJson
  fieldErrors.value = {}
  try {
    const parsed = JSON.parse(argsJson)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      fieldState.value = hydrateStateFromArgs(fields.value, parsed as Record<string, unknown>)
      base64Metas.value = {}
      if (filledOptionalCount.value > 0) showOptional.value = true
      editor.value = 'form'
      emit('error', '')
      return
    }
  } catch {
    // fallback to json mode
  }
  editor.value = 'json'
}

defineExpose({
  collectArgs,
  previewArgs,
  applyExternalArgs
})
</script>

<template>
  <div>
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="min-w-0">
        <p class="mono text-xs font-medium">{{ tool.qualified }}</p>
        <template v-if="tool.description">
          <p class="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            {{ translateText?.(tool.description) ?? tool.description }}
          </p>
          <p
            v-if="translateText?.(tool.description)"
            class="mt-0.5 text-[10px] leading-relaxed text-muted-foreground/70"
          >
            {{ tool.description }}
          </p>
        </template>
      </div>
      <div class="flex items-center gap-1.5">
        <Button
          v-if="fields.length"
          type="button"
          variant="ghost"
          size="sm"
          class="h-7 px-2 text-[11px]"
          @click="fillExample"
        >
          <Wand2 class="h-3 w-3" />
          {{ t('tools.form.fillExample') }}
        </Button>
        <Button
          v-if="fields.length"
          type="button"
          variant="ghost"
          size="sm"
          class="h-7 px-2 text-[11px]"
          @click="resetForTool"
        >
          <RotateCcw class="h-3 w-3" />
          {{ t('tools.form.reset') }}
        </Button>
        <div class="flex gap-1 rounded-lg border p-1">
          <button
            type="button"
            class="rounded-md px-2 py-0.5 text-[11px] transition-colors"
            :class="
              editor === 'form' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'
            "
            @click="switchEditor('form')"
          >
            {{ t('tools.editor.form') }}
          </button>
          <button
            type="button"
            class="rounded-md px-2 py-0.5 text-[11px] transition-colors"
            :class="
              editor === 'json' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'
            "
            @click="switchEditor('json')"
          >
            {{ t('tools.editor.json') }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="editor === 'form'" class="mt-3 space-y-3">
      <div v-if="!fields.length" class="rounded-lg border border-dashed p-3 text-[11px] text-muted-foreground">
        {{ t('tools.noArgs') }}
      </div>

      <template v-else-if="shouldGroupOptional">
        <div class="space-y-2.5">
          <p class="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            {{ t('tools.form.requiredGroup') }} ({{ requiredFields.length }})
          </p>
          <FieldWidget
            v-for="field in requiredFields"
            :key="field.name"
            :field="field"
            :model-value="fieldState[field.name]"
            :base64-meta="base64Metas[field.name]"
            :translate-text="translateText"
            :error="fieldErrors[field.name]"
            :field-errors="fieldErrors"
            @update:model-value="updateFieldValue(field.name, $event)"
            @update:base64-meta="updateBase64Meta(field.name, $event)"
            @detected-mime="onDetectedMime"
            @error="emit('error', $event)"
          />
        </div>

        <div class="rounded-lg border">
          <button
            type="button"
            class="flex w-full items-center gap-1.5 px-3 py-2 text-left text-[11px] font-medium text-muted-foreground hover:bg-secondary/40"
            @click="showOptional = !showOptional"
          >
            <component :is="showOptional ? ChevronDown : ChevronRight" class="h-3.5 w-3.5" />
            <span>{{ t('tools.form.optionalGroup') }} ({{ optionalFields.length }})</span>
            <span
              v-if="filledOptionalCount > 0"
              class="ml-auto rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary"
            >
              {{ filledOptionalCount }}
            </span>
          </button>
          <div v-if="showOptional" class="space-y-2.5 border-t p-3">
            <FieldWidget
              v-for="field in optionalFields"
              :key="field.name"
              :field="field"
              :model-value="fieldState[field.name]"
              :base64-meta="base64Metas[field.name]"
              :translate-text="translateText"
              :error="fieldErrors[field.name]"
              :field-errors="fieldErrors"
              @update:model-value="updateFieldValue(field.name, $event)"
              @update:base64-meta="updateBase64Meta(field.name, $event)"
              @detected-mime="onDetectedMime"
              @error="emit('error', $event)"
            />
          </div>
        </div>
      </template>

      <div v-else class="space-y-2.5">
        <FieldWidget
          v-for="field in fields"
          :key="field.name"
          :field="field"
          :model-value="fieldState[field.name]"
          :base64-meta="base64Metas[field.name]"
          :translate-text="translateText"
          :error="fieldErrors[field.name]"
          :field-errors="fieldErrors"
          @update:model-value="updateFieldValue(field.name, $event)"
          @update:base64-meta="updateBase64Meta(field.name, $event)"
          @detected-mime="onDetectedMime"
          @error="emit('error', $event)"
        />
      </div>
    </div>

    <div v-else class="mt-3">
      <textarea v-model="argsText" class="field mono h-44 text-xs" placeholder='{"path": "apps"}' spellcheck="false" />
    </div>

    <details v-if="outputSchemaJson" class="mt-3 rounded-lg border bg-secondary/20 text-[11px]">
      <summary class="flex cursor-pointer items-center gap-1.5 px-3 py-1.5 text-muted-foreground hover:text-foreground">
        <Code2 class="h-3.5 w-3.5" />
        <span>{{ t('tools.form.outputSchema') }}</span>
      </summary>
      <pre class="mono max-h-48 overflow-auto border-t p-2.5 text-[10px] leading-relaxed text-muted-foreground">{{
        outputSchemaJson
      }}</pre>
    </details>
  </div>
</template>
