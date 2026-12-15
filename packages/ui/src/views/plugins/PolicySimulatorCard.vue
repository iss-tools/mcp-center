<script setup lang="ts">
import { computed, ref } from 'vue'
import { FlaskConical } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Select, type SelectOption } from '@/components/ui/select'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import type { PolicyDecision, PolicyExplain, ServerEntry } from '@/types'

const props = defineProps<{
  servers: ServerEntry[]
}>()

const center = useCenter()
const { t } = useI18n()

const decisionLabel = computed<Record<PolicyDecision, string>>(() => ({
  allow: t('common.allow'),
  ask: t('common.ask'),
  deny: t('common.deny')
}))

const simulateServerOptions = computed<SelectOption[]>(() => [
  { value: '', label: t('policy.simAnySource') },
  ...props.servers.map((server) => ({
    value: server.id,
    label: `${server.id} (${server.transport})`
  }))
])

function decisionText(value: PolicyDecision): string {
  if (value === 'allow') return 'text-emerald-700'
  if (value === 'deny') return 'text-rose-600'
  return 'text-amber-600'
}

const simulate = ref({ serverId: '', tool: '', command: '', targetPath: '' })
const simulated = ref<PolicyExplain | null>(null)
const simulating = ref(false)
const simulateError = ref('')

async function runSimulate(): Promise<void> {
  simulateError.value = ''
  simulated.value = null
  if (!simulate.value.tool.trim()) {
    simulateError.value = t('policy.simNeedTool')
    return
  }
  simulating.value = true
  try {
    simulated.value = await center.evaluatePolicy({
      serverId: simulate.value.serverId || undefined,
      tool: simulate.value.tool.trim(),
      command: simulate.value.command.trim() || undefined,
      targetPath: simulate.value.targetPath.trim() || undefined
    })
  } catch (error) {
    simulateError.value = error instanceof Error ? error.message : String(error)
  } finally {
    simulating.value = false
  }
}
</script>

<template>
  <Card class="overflow-hidden">
    <div class="border-b p-4">
      <h3 class="flex items-center gap-2 text-sm font-semibold">
        <FlaskConical class="h-3.5 w-3.5" />
        {{ t('policy.simTitle') }}
      </h3>
      <p class="mt-1 text-xs text-muted-foreground">{{ t('policy.simDesc') }}</p>
      <div class="mt-3 grid gap-2 sm:grid-cols-[160px_130px_minmax(0,1fr)]">
        <Select v-model="simulate.serverId" :options="simulateServerOptions" :placeholder="t('policy.simAnySource')" />
        <input v-model="simulate.tool" class="field mono text-xs" :placeholder="t('policy.simToolPlaceholder')" />
        <input v-model="simulate.command" class="field mono text-xs" :placeholder="t('policy.simCmdPlaceholder')" />
      </div>
      <div class="mt-2 flex gap-2">
        <input
          v-model="simulate.targetPath"
          class="field mono flex-1 text-xs"
          :placeholder="t('policy.simPathPlaceholder')"
        />
        <Button variant="outline" size="sm" :disabled="simulating" @click="runSimulate">
          {{ simulating ? t('policy.simRunning') : t('policy.simTitle') }}
        </Button>
      </div>
    </div>

    <div v-if="simulateError" class="px-4 py-3 text-xs text-rose-600">{{ simulateError }}</div>
    <div v-else-if="simulated" class="px-4 py-3">
      <p class="text-xs">
        {{ t('policy.simResult') }}
        <span class="font-medium" :class="decisionText(simulated.decision)">{{
          decisionLabel[simulated.decision]
        }}</span>
        <span v-if="simulated.ruleId" class="ml-2 text-muted-foreground">{{
          t('policy.simHitRule', { id: simulated.ruleId })
        }}</span>
        <span class="ml-2 text-muted-foreground">{{ simulated.reason }}</span>
      </p>
      <ul class="mt-2 space-y-1">
        <li v-for="(step, index) in simulated.steps" :key="index" class="flex gap-2 text-[11px]">
          <span class="w-20 shrink-0 text-muted-foreground">{{ step.label }}</span>
          <span class="w-8 shrink-0" :class="decisionText(step.decision)">{{ step.decision }}</span>
          <span class="min-w-0 flex-1 text-muted-foreground">{{ step.detail }}</span>
        </li>
      </ul>
    </div>
    <p v-else class="px-4 py-4 text-xs text-muted-foreground">{{ t('policy.simHint') }}</p>
  </Card>
</template>
