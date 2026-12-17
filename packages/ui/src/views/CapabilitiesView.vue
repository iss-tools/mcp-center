<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { Server, Waypoints, Wrench } from 'lucide-vue-next'
import McpView from '@/views/McpView.vue'
import { useI18n } from '@/composables/useI18n'

const GroupsView = defineAsyncComponent(() => import('@/views/GroupsView.vue'))
const ToolsView = defineAsyncComponent(() => import('@/views/ToolsView.vue'))

export type CapabilitiesSubTab = 'mcps' | 'groups' | 'tools'

const props = withDefaults(
  defineProps<{
    subTab?: CapabilitiesSubTab
  }>(),
  {
    subTab: 'mcps'
  }
)

const emit = defineEmits<{
  'update:subTab': [value: CapabilitiesSubTab]
}>()

const { t } = useI18n()
const active = ref<CapabilitiesSubTab>(props.subTab)

watch(
  () => props.subTab,
  (next) => {
    if (next && next !== active.value) active.value = next
  }
)

function select(tab: CapabilitiesSubTab): void {
  active.value = tab
  emit('update:subTab', tab)
}

const tabs = computed<{ key: CapabilitiesSubTab; label: string; icon: typeof Server }[]>(() => [
  { key: 'mcps', label: t('nav.mcps'), icon: Server },
  { key: 'groups', label: t('nav.groups'), icon: Waypoints },
  { key: 'tools', label: t('nav.tools'), icon: Wrench }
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

    <McpView v-if="active === 'mcps'" />
    <GroupsView v-else-if="active === 'groups'" />
    <ToolsView v-else />
  </div>
</template>
