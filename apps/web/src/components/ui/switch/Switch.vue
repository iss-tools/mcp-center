<script setup lang="ts">
import { cn } from '@/lib/utils'

const model = defineModel<boolean>({ default: false })
const props = defineProps<{ disabled?: boolean; class?: string }>()
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="model"
    :disabled="props.disabled"
    :class="
      cn(
        'peer inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
        model ? 'bg-primary' : 'bg-input',
        props.class
      )
    "
    @click="model = !model"
  >
    <span
      :class="
        cn(
          'pointer-events-none block h-5 w-5 rounded-full bg-background shadow-lg ring-0 transition-transform',
          model ? 'translate-x-5' : 'translate-x-0'
        )
      "
    />
  </button>
</template>
