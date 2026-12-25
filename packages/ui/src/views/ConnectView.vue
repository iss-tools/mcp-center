<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue'
import { Code2, Globe, KeyRound } from 'lucide-vue-next'
import SettingsView from '@/views/SettingsView.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'

const AuthCredentialsView = defineAsyncComponent(() => import('@/views/AuthCredentialsView.vue'))
const OpenApiView = defineAsyncComponent(() => import('@/views/OpenApiView.vue'))

export type ConnectSubTab = 'ingress' | 'auth' | 'api'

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

const center = useCenter()
const { t } = useI18n()
const active = ref<ConnectSubTab>(props.subTab)
const pendingOAuthCount = ref(0)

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

async function refreshPendingOAuth(): Promise<void> {
  try {
    const res = await center.api.listPendingOAuth()
    pendingOAuthCount.value = res.pending.length
  } catch {
    // ignore if unavailable
  }
}

onMounted(() => {
  void refreshPendingOAuth()
})

watch(
  () => [active.value, center.state.value?.status.startedAt] as const,
  () => {
    void refreshPendingOAuth()
  }
)

const tabs = computed<{ key: ConnectSubTab; label: string; icon: typeof Globe; badge?: number }[]>(() => [
  { key: 'ingress', label: t('nav.settings'), icon: Globe },
  { key: 'auth', label: '凭证与授权', icon: KeyRound, badge: pendingOAuthCount.value },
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
        <span
          v-if="item.badge && item.badge > 0"
          class="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
          :class="active === item.key ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-700'"
        >
          {{ item.badge }}
        </span>
      </button>
    </div>

    <SettingsView v-if="active === 'ingress'" @open-auth="select('auth')" />
    <AuthCredentialsView v-else-if="active === 'auth'" @update:pending-count="pendingOAuthCount = $event" />
    <OpenApiView v-else @open-auth="select('auth')" />
  </div>
</template>
