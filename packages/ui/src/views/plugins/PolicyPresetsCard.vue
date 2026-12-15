<script setup lang="ts">
import { computed, ref } from 'vue'
import { Layers } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useI18n } from '@/composables/useI18n'
import { POLICY_PRESETS, presetStatus, togglePreset, type PolicyPreset } from '@/lib/policy-presets'
import type { PolicyRule } from '@/types'

const props = defineProps<{
  rules: PolicyRule[]
}>()

const emit = defineEmits<{
  'update:rules': [rules: PolicyRule[]]
}>()

const { t } = useI18n()

const presetFilter = ref<'all' | PolicyPreset['tone']>('all')

const presetToneLabel = computed<Record<PolicyPreset['tone'], string>>(() => ({
  danger: t('policy.presetTone.danger'),
  warn: t('policy.presetTone.warn'),
  safe: t('policy.presetTone.safe'),
  neutral: t('policy.presetTone.neutral')
}))

function presetBadgeClass(tone: PolicyPreset['tone']): string {
  if (tone === 'danger') return 'border-rose-200 bg-rose-50 text-rose-700'
  if (tone === 'warn') return 'border-amber-200 bg-amber-50 text-amber-700'
  if (tone === 'safe') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  return 'border-slate-200 bg-slate-50 text-slate-600'
}

const presetFilterOptions = computed<{ key: 'all' | PolicyPreset['tone']; label: string }[]>(() => [
  { key: 'all', label: t('common.all') },
  { key: 'danger', label: t('policy.presetTone.danger') },
  { key: 'warn', label: t('policy.presetTone.warn') },
  { key: 'safe', label: t('policy.presetTone.safe') },
  { key: 'neutral', label: t('policy.presetTone.neutral') }
])

const presetCards = computed(() =>
  POLICY_PRESETS.filter((preset) => presetFilter.value === 'all' || preset.tone === presetFilter.value).map(
    (preset) => ({
      preset,
      status: presetStatus(preset, props.rules)
    })
  )
)

function handleTogglePreset(preset: PolicyPreset): void {
  emit('update:rules', togglePreset(preset, props.rules))
}
</script>

<template>
  <Card class="overflow-hidden">
    <div class="flex flex-col gap-2 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h3 class="flex items-center gap-2 text-sm font-semibold">
          <Layers class="h-3.5 w-3.5" />
          {{ t('policy.presetsTitle') }}
          <span class="text-xs font-normal text-muted-foreground">{{
            t('policy.presetsCount', { count: POLICY_PRESETS.length })
          }}</span>
        </h3>
        <p class="mt-1 text-xs text-muted-foreground">{{ t('policy.presetsDesc') }}</p>
      </div>
      <div class="flex shrink-0 flex-wrap gap-1">
        <button
          v-for="tab in presetFilterOptions"
          :key="tab.key"
          type="button"
          class="rounded-full border px-2.5 py-0.5 text-[11px] transition-colors"
          :class="
            presetFilter === tab.key
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-background text-muted-foreground hover:bg-secondary'
          "
          @click="presetFilter = tab.key"
        >
          {{ tab.label }}
        </button>
      </div>
    </div>
    <div class="grid gap-3 p-4 sm:grid-cols-2">
      <div
        v-for="{ preset, status } in presetCards"
        :key="preset.id"
        class="flex flex-col justify-between gap-3 rounded-lg border p-3 transition-colors"
        :class="status.state === 'full' ? 'border-primary/40 bg-primary/[0.03]' : 'bg-background'"
      >
        <div>
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-1.5">
              <span class="truncate text-xs font-semibold">{{ t(preset.nameKey) }}</span>
              <span
                class="shrink-0 rounded-full border px-1.5 py-0.5 text-[10px]"
                :class="presetBadgeClass(preset.tone)"
              >
                {{ presetToneLabel[preset.tone] }}
              </span>
            </div>
            <span class="shrink-0 text-[10px] text-muted-foreground">
              {{ t('policy.presetMatched', { matched: status.matched, total: status.total }) }}
            </span>
          </div>
          <p class="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">{{ t(preset.descriptionKey) }}</p>
        </div>
        <div class="flex items-center justify-between gap-2 pt-1">
          <span
            class="text-[11px]"
            :class="
              status.state === 'full'
                ? 'text-emerald-700'
                : status.state === 'partial'
                  ? 'text-amber-700'
                  : 'text-muted-foreground'
            "
          >
            {{
              status.state === 'full'
                ? t('policy.presetState.full')
                : status.state === 'partial'
                  ? t('policy.presetState.partial')
                  : t('policy.presetState.none')
            }}
          </span>
          <Button
            :variant="status.state === 'full' ? 'outline' : 'default'"
            size="sm"
            class="h-7 px-2.5 text-[11px]"
            @click="handleTogglePreset(preset)"
          >
            {{
              status.state === 'full'
                ? t('policy.presetAction.remove')
                : status.state === 'partial'
                  ? t('policy.presetAction.complete')
                  : t('policy.presetAction.enable')
            }}
          </Button>
        </div>
      </div>
    </div>
  </Card>
</template>
