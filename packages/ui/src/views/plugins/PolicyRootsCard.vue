<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, FolderLock } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Select, type SelectOption } from '@/components/ui/select'
import Switch from '@/components/ui/switch/Switch.vue'
import { useI18n } from '@/composables/useI18n'
import type { PolicyConfig, PolicyDecision } from '@/types'

const props = defineProps<{
  roots: PolicyConfig['roots']
  outsideRoots: PolicyDecision
  enforceReadOnlyRoots: boolean
}>()

const emit = defineEmits<{
  navigate: [tab: string]
  'update:outsideRoots': [value: PolicyDecision]
  'update:enforceReadOnlyRoots': [value: boolean]
}>()

const { t } = useI18n()

const outsideRootsOptions = computed<SelectOption<PolicyDecision>[]>(() => [
  { value: 'ask', label: t('common.ask') },
  { value: 'allow', label: t('common.allow') },
  { value: 'deny', label: t('common.deny') }
])
</script>

<template>
  <Card class="overflow-hidden">
    <div class="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h3 class="text-sm font-semibold">{{ t('policy.rootsTitle') }}</h3>
        <p class="mt-1 text-xs text-muted-foreground">{{ t('policy.rootsDesc') }}</p>
      </div>
      <Button variant="outline" size="sm" @click="emit('navigate', 'system')">
        <ArrowUpRight class="h-3.5 w-3.5" />
        {{ t('policy.manageRoots') }}
      </Button>
    </div>

    <div class="divide-y">
      <div
        v-for="(root, index) in props.roots"
        :key="`${root.path}-${index}`"
        class="flex items-center gap-3 px-4 py-2.5"
      >
        <div class="rounded-lg border bg-secondary/50 p-2 text-muted-foreground">
          <FolderLock class="h-3.5 w-3.5" />
        </div>
        <code class="mono min-w-0 flex-1 truncate text-xs">{{ root.path }}</code>
        <span class="shrink-0 rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground">
          {{ root.mode === 'ro' ? t('system.ro') : t('system.rw') }}
        </span>
      </div>
      <p v-if="props.roots.length === 0" class="px-4 py-8 text-center text-xs text-muted-foreground">
        {{ t('policy.emptyRoots') }}
      </p>
    </div>

    <div class="grid gap-3 border-t bg-secondary/20 px-4 py-3 sm:grid-cols-2">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs">{{ t('policy.outsideRoots') }}</span>
        <Select
          :model-value="props.outsideRoots"
          :options="outsideRootsOptions"
          class="w-28"
          @update:model-value="(value) => value && emit('update:outsideRoots', value)"
        />
      </div>
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs">{{ t('policy.enforceReadOnly') }}</span>
        <Switch
          :model-value="props.enforceReadOnlyRoots"
          @update:model-value="(value: boolean) => emit('update:enforceReadOnlyRoots', value)"
        />
      </div>
    </div>
  </Card>
</template>
