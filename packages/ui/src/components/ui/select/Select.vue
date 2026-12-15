<script setup lang="ts" generic="T extends string = string">
import { computed } from 'vue'
import { Check, ChevronDown } from 'lucide-vue-next'
import {
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport
} from 'reka-ui'
import { useI18n } from '@/composables/useI18n'
import { cn } from '@/lib/utils'

export interface SelectOption<V extends string = string> {
  value: V
  label: string
  desc?: string
  disabled?: boolean
}

const { t } = useI18n()
const EMPTY_SENTINEL = '__mcp_center_empty__'

const model = defineModel<T>()
const props = defineProps<{
  options: SelectOption<T>[]
  placeholder?: string
  disabled?: boolean
  class?: string
  contentClass?: string
}>()

const internalValue = computed({
  get: () => ((model.value ?? '') === '' ? EMPTY_SENTINEL : String(model.value)),
  set: (value: string) => {
    model.value = (value === EMPTY_SENTINEL ? '' : value) as T
  }
})

const normalizedOptions = computed(() =>
  props.options.map((opt) => ({
    ...opt,
    internalValue: opt.value === '' ? EMPTY_SENTINEL : String(opt.value)
  }))
)
</script>

<template>
  <SelectRoot v-model="internalValue" :disabled="props.disabled">
    <SelectTrigger
      :class="
        cn(
          'flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 py-1.5 text-left text-xs text-foreground shadow-sm transition-colors hover:bg-secondary/30 focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50',
          props.class
        )
      "
    >
      <SelectValue :placeholder="props.placeholder ?? t('ui.select.placeholder')" class="min-w-0 flex-1 truncate" />
      <ChevronDown class="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
    </SelectTrigger>

    <SelectPortal>
      <SelectContent
        position="popper"
        :side-offset="4"
        :class="
          cn(
            'mcp-center-ui z-[70] max-h-64 min-w-[var(--reka-select-trigger-width)] overflow-hidden rounded-xl border bg-card text-foreground shadow-xl',
            props.contentClass
          )
        "
      >
        <SelectViewport class="p-1">
          <SelectItem
            v-for="item in normalizedOptions"
            :key="item.internalValue"
            :value="item.internalValue"
            :disabled="item.disabled"
            class="relative flex cursor-pointer select-none items-center gap-2 rounded-lg py-1.5 pl-7 pr-2.5 text-xs outline-none transition-colors data-[disabled]:pointer-events-none data-[highlighted]:bg-secondary data-[disabled]:opacity-50"
          >
            <SelectItemIndicator class="absolute left-2 inline-flex items-center justify-center text-primary">
              <Check class="h-3.5 w-3.5" />
            </SelectItemIndicator>
            <SelectItemText class="truncate">{{ item.label }}</SelectItemText>
            <span v-if="item.desc" class="ml-auto truncate text-[10px] text-muted-foreground">{{ item.desc }}</span>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
