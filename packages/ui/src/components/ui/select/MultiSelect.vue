<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, ChevronDown, Plus, Search, X } from 'lucide-vue-next'
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'
import { useI18n } from '@/composables/useI18n'
import { cn } from '@/lib/utils'

export interface MultiSelectOption {
  value: string
  label: string
  desc?: string
}

const { t } = useI18n()
const model = defineModel<string[]>({ default: () => [] })
const props = withDefaults(
  defineProps<{
    options: MultiSelectOption[]
    placeholder?: string
    searchPlaceholder?: string
    emptyText?: string
    allowCustom?: boolean
    disabled?: boolean
    mono?: boolean
    class?: string
  }>(),
  {
    allowCustom: false,
    disabled: false,
    mono: false
  }
)

const placeholderText = computed(() => props.placeholder ?? t('ui.multiSelect.placeholder'))
const searchPlaceholderText = computed(() => props.searchPlaceholder ?? t('ui.multiSelect.searchPlaceholder'))
const emptyLabelText = computed(() => props.emptyText ?? t('ui.multiSelect.emptyText'))

const open = ref(false)
const query = ref('')

const selectedSet = computed(() => new Set(model.value))

const optionMap = computed(() => new Map(props.options.map((opt) => [opt.value, opt])))

const filteredOptions = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.options
  return props.options.filter(
    (opt) =>
      opt.value.toLowerCase().includes(q) ||
      opt.label.toLowerCase().includes(q) ||
      (opt.desc?.toLowerCase().includes(q) ?? false)
  )
})

const canAddCustom = computed(() => {
  if (!props.allowCustom) return false
  const q = query.value.trim()
  if (!q) return false
  return !selectedSet.value.has(q) && !props.options.some((opt) => opt.value === q)
})

function toggle(value: string): void {
  if (selectedSet.value.has(value)) {
    model.value = model.value.filter((item) => item !== value)
  } else {
    model.value = [...model.value, value]
  }
}

function remove(value: string): void {
  model.value = model.value.filter((item) => item !== value)
}

function clearAll(): void {
  model.value = []
}

function addCustom(): void {
  const value = query.value.trim()
  if (!value || !props.allowCustom) return
  if (!selectedSet.value.has(value)) {
    model.value = [...model.value, value]
  }
  query.value = ''
}

function labelOf(value: string): string {
  return optionMap.value.get(value)?.label ?? value
}
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger as-child :disabled="props.disabled">
      <button
        type="button"
        :disabled="props.disabled"
        :class="
          cn(
            'flex min-h-9 w-full items-center justify-between gap-2 rounded-lg border border-input bg-background px-2.5 py-1.5 text-left text-xs text-foreground shadow-sm transition-colors hover:bg-secondary/30 focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50',
            props.class
          )
        "
      >
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          <span v-if="model.length === 0" class="px-0.5 text-muted-foreground">{{ placeholderText }}</span>
          <span
            v-for="val in model"
            :key="val"
            class="inline-flex max-w-full items-center gap-1 rounded-md border bg-secondary px-1.5 py-0.5 text-[11px]"
            :class="props.mono ? 'mono' : ''"
          >
            <span class="truncate">{{ labelOf(val) }}</span>
            <span
              role="button"
              tabindex="0"
              class="rounded p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
              :aria-label="t('common.remove')"
              @pointerdown.stop.prevent
              @click.stop.prevent="remove(val)"
              @keydown.enter.stop.prevent="remove(val)"
            >
              <X class="h-2.5 w-2.5" />
            </span>
          </span>
        </div>
        <ChevronDown class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      </button>
    </PopoverTrigger>

    <PopoverPortal>
      <PopoverContent
        align="start"
        :side-offset="4"
        class="z-[70] w-[var(--reka-popover-trigger-width)] min-w-[240px] overflow-hidden rounded-xl border bg-card text-foreground shadow-xl"
      >
        <div class="flex items-center gap-1.5 border-b px-2.5 py-2">
          <Search class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input
            v-model="query"
            type="text"
            class="w-full bg-transparent text-xs outline-none placeholder:text-muted-foreground"
            :class="props.mono ? 'mono' : ''"
            :placeholder="searchPlaceholderText"
            @keydown.enter.prevent="canAddCustom ? addCustom() : undefined"
          />
          <button
            v-if="model.length > 0"
            type="button"
            class="shrink-0 text-[11px] text-muted-foreground hover:text-foreground"
            @mousedown.prevent
            @click.stop="clearAll"
          >
            {{ t('common.clear') }}
          </button>
        </div>

        <div class="max-h-56 overflow-y-auto p-1">
          <button
            v-if="canAddCustom"
            type="button"
            class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-primary transition-colors hover:bg-secondary"
            @mousedown.prevent
            @click.stop="addCustom"
          >
            <Plus class="h-3.5 w-3.5 shrink-0" />
            <span class="truncate">
              {{ t('ui.multiSelect.addPattern') }} <code class="mono font-medium">{{ query.trim() }}</code>
            </span>
          </button>

          <button
            v-for="opt in filteredOptions"
            :key="opt.value"
            type="button"
            class="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-secondary"
            @mousedown.prevent
            @click.stop="toggle(opt.value)"
          >
            <span
              class="flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border"
              :class="selectedSet.has(opt.value) ? 'border-primary bg-primary text-primary-foreground' : 'border-input'"
            >
              <Check v-if="selectedSet.has(opt.value)" class="h-2.5 w-2.5" />
            </span>
            <span class="min-w-0 flex-1 truncate" :class="props.mono ? 'mono' : ''">{{ opt.label }}</span>
            <span v-if="opt.desc" class="shrink-0 truncate text-[10px] text-muted-foreground">{{ opt.desc }}</span>
          </button>

          <p
            v-if="filteredOptions.length === 0 && !canAddCustom"
            class="px-2 py-4 text-center text-[11px] text-muted-foreground"
          >
            {{ emptyLabelText }}
          </p>
        </div>

        <div class="flex items-center justify-between border-t bg-secondary/20 px-2.5 py-1.5 text-[11px]">
          <span class="text-muted-foreground">{{ t('ui.multiSelect.selectedCount', { count: model.length }) }}</span>
          <button type="button" class="font-medium text-primary hover:underline" @click.stop="open = false">
            {{ t('common.done') }}
          </button>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
