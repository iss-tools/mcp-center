<script setup lang="ts">
import { computed } from 'vue'
import { Copy, FileDiff } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import type { DiffArtifact } from '@/lib/tool-debug/output-pipeline'

const props = defineProps<{
  artifact: DiffArtifact
}>()

const center = useCenter()
const { t } = useI18n()

const lines = computed(() => props.artifact.content.split(/\r?\n/))

function lineClass(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
    return 'bg-secondary/60 font-semibold text-muted-foreground'
  }
  if (line.startsWith('@@')) return 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
  if (line.startsWith('+')) return 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-300'
  if (line.startsWith('-')) return 'bg-rose-500/10 text-rose-800 dark:text-rose-300'
  return 'text-foreground/85'
}
</script>

<template>
  <div class="overflow-hidden rounded-lg border bg-background">
    <div class="flex items-center gap-2 border-b bg-secondary/30 px-2.5 py-1.5 text-[11px]">
      <FileDiff class="h-3.5 w-3.5 shrink-0 text-primary" />
      <span class="mono font-medium text-foreground">{{ artifact.title }}</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        class="ml-auto h-6 px-1.5 text-[10px]"
        @click="center.copyText(artifact.content, t('common.copiedResult'))"
      >
        <Copy class="h-3 w-3" />
        {{ t('common.copy') }}
      </Button>
    </div>
    <div class="mono max-h-72 overflow-auto text-[11px] leading-relaxed">
      <div v-for="(line, idx) in lines" :key="idx" class="whitespace-pre px-2.5 py-0.5" :class="lineClass(line)">
        {{ line || ' ' }}
      </div>
    </div>
  </div>
</template>
