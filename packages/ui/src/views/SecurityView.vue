<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { Blocks, Check, Save, ShieldCheck, ShieldHalf } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import ApprovalsView from '@/views/ApprovalsView.vue'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'

const PolicyGuardPanel = defineAsyncComponent(() => import('@/views/plugins/PolicyGuardPanel.vue'))
const PluginView = defineAsyncComponent(() => import('@/views/PluginView.vue'))

export type SecuritySubTab = 'approvals' | 'policy' | 'plugins'

const props = withDefaults(
  defineProps<{
    subTab?: SecuritySubTab
  }>(),
  {
    subTab: 'approvals'
  }
)

const emit = defineEmits<{
  'update:subTab': [value: SecuritySubTab]
  navigate: [tab: string, subTab?: string]
}>()

const center = useCenter()
const { t } = useI18n()
const active = ref<SecuritySubTab>(props.subTab)
const policyPanel = ref<{ save: () => Promise<boolean> } | null>(null)
const savingPolicy = ref(false)

watch(
  () => props.subTab,
  (next) => {
    if (next && next !== active.value) active.value = next
  }
)

function select(tab: SecuritySubTab): void {
  active.value = tab
  emit('update:subTab', tab)
}

async function savePolicy(): Promise<void> {
  if (!policyPanel.value || savingPolicy.value) return
  savingPolicy.value = true
  try {
    await policyPanel.value.save()
  } finally {
    savingPolicy.value = false
  }
}

function handlePolicyNavigate(target: string): void {
  if (target === 'system') {
    emit('navigate', 'system', 'workspace')
  } else {
    emit('navigate', target)
  }
}

const tabs = computed<{ key: SecuritySubTab; label: string; icon: typeof ShieldCheck }[]>(() => [
  { key: 'approvals', label: t('nav.approvals'), icon: ShieldCheck },
  { key: 'policy', label: t('security.tab.policy'), icon: ShieldHalf },
  { key: 'plugins', label: t('nav.plugins'), icon: Blocks }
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
          v-if="item.key === 'approvals' && center.pendingCount.value > 0"
          class="rounded-full px-1.5 py-0.5 text-[10px] font-semibold"
          :class="active === 'approvals' ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-700'"
        >
          {{ center.pendingCount.value }}
        </span>
      </button>
    </div>

    <ApprovalsView v-if="active === 'approvals'" />

    <div v-else-if="active === 'policy'" class="space-y-5">
      <PolicyGuardPanel ref="policyPanel" @navigate="handlePolicyNavigate" />
      <div class="flex items-center justify-between rounded-xl border bg-card px-4 py-3">
        <p class="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Check class="h-3.5 w-3.5 text-emerald-600" />
          {{ t('plugins.modal.footerPanel') }}
        </p>
        <Button size="sm" :disabled="savingPolicy || center.busy.value" @click="savePolicy">
          <Save class="h-3.5 w-3.5" />
          {{ t('security.savePolicy') }}
        </Button>
      </div>
    </div>

    <PluginView v-else />
  </div>
</template>
