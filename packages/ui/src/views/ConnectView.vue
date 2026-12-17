<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { Code2, Globe } from 'lucide-vue-next'
import SettingsView from '@/views/SettingsView.vue'
import { useI18n } from '@/composables/useI18n'

const OpenApiView = defineAsyncComponent(() => import('@/views/OpenApiView.vue'))

export type ConnectSubTab = 'ingress' | 'api'

const props = withDefaults(
  defineProps<{
    subTab?: ConnectSubTab
  }>(),
  {
    subTab: 'ingress'
  }
)

const emit = defineEmits<{
  'update:subTab': [value: ConnectSubTab]
}>()

const { t } = useI18n()
const active = ref<ConnectSubTab>(props.subTab)

watch(
  () => props.subTab,
  (next) => {
    if (next && next !== active.value) active.value = next
  }
)

function select(tab: ConnectSubTab): void {
  active.value = tab
  emit('update:subTab', tab)
}

const tabs = computed<{ key: ConnectSubTab; label: string; icon: typeof Globe }[]>(() => [
  { key: 'ingress', label: t('nav.settings'), icon: Globe },
  { key: 'api', label: t('nav.api'), icon: Code2 }
])
</script>

<template>
  <div class="space-y-5">
    <div class="inline-flex flex-wrap gap-1 rounded-lg border bg-card p-1">
      <button
        v-for="item in tabs"
        :key="item.key"
        type="button"
        class="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
        :class="
          active === item.key
            ? 'bg-primary text-primary-foreground shadow-sm'
            : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
        "
        @click="select(item.key)"
      >
        <component :is="item.icon" class="h-3.5 w-3.5" />
        {{ item.label }}
      </button>
    </div>

    <SettingsView v-if="active === 'ingress'" />
    <OpenApiView v-else />
  </div>
</template>
