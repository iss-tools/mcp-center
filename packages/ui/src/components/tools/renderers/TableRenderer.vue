<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Search, Table as TableIcon } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import type { TableArtifact } from '@/lib/tool-debug/output-pipeline'

const props = defineProps<{
  artifact: TableArtifact
}>()

const center = useCenter()
const { t } = useI18n()

const filterQuery = ref('')
const limit = ref(20)

watch(
  () => props.artifact,
  () => {
    filterQuery.value = ''
    limit.value = 20
  }
)

const filteredRows = computed(() => {
  const q = filterQuery.value.trim().toLowerCase()
  if (!q) return props.artifact.rows
  return props.artifact.rows.filter((row) =>
    props.artifact.columns.some((col) => {
      const val = row[col]
      if (val === undefined || val === null) return false
      const str = typeof val === 'object' ? JSON.stringify(val) : String(val)
      return str.toLowerCase().includes(q)
    })
  )
})

const visibleRows = computed(() => filteredRows.value.slice(0, limit.value))

function formatCell(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'object') {
    const json = JSON.stringify(value)
    return json.length > 80 ? `${json.slice(0, 80)}…` : json
  }
  return String(value)
}

function copyCell(value: unknown): void {
  if (value === undefined || value === null) return
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  if (!text) return
  void center.copyText(text, t('common.copiedResult'))
}
</script>

<template>
  <div class="overflow-hidden rounded-lg border bg-background">
    <div class="flex flex-wrap items-center gap-2 border-b bg-secondary/30 px-2.5 py-1.5 text-[11px]">
      <TableIcon class="h-3.5 w-3.5 shrink-0 text-primary" />
      <span class="mono font-medium text-foreground">{{ artifact.title }}</span>
      <span class="text-[10px] text-muted-foreground">
        {{ t('tools.table.rows', { count: filteredRows.length }) }}
      </span>
      <div
        v-if="artifact.rows.length > 5"
        class="ml-auto flex items-center gap-1 rounded border bg-background px-2 py-0.5"
      >
        <Search class="h-3 w-3 text-muted-foreground" />
        <input
          v-model="filterQuery"
          class="w-36 bg-transparent text-[11px] outline-none"
          :placeholder="t('tools.table.search')"
        />
      </div>
    </div>

    <div class="max-h-72 overflow-auto">
      <table class="w-full border-collapse text-left text-[11px]">
        <thead class="sticky top-0 bg-secondary/80 backdrop-blur">
          <tr>
            <th
              v-for="col in artifact.columns"
              :key="col"
              class="mono whitespace-nowrap border-b px-2.5 py-1.5 text-[10px] font-medium text-muted-foreground"
            >
              {{ col }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, rIdx) in visibleRows" :key="rIdx" class="border-b last:border-b-0 hover:bg-secondary/30">
            <td
              v-for="col in artifact.columns"
              :key="col"
              class="mono max-w-[260px] cursor-pointer truncate px-2.5 py-1.5 text-[11px]"
              :title="formatCell(row[col])"
              @click="copyCell(row[col])"
            >
              {{ formatCell(row[col]) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div
      v-if="filteredRows.length > limit"
      class="flex items-center justify-center border-t bg-secondary/20 px-2.5 py-1.5"
    >
      <Button type="button" variant="ghost" size="sm" class="h-6 text-[10px]" @click="limit += 50">
        {{ t('tools.table.showMore', { remaining: filteredRows.length - limit }) }}
      </Button>
    </div>
  </div>
</template>
