<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, Download, Eraser, RefreshCw, Search, Terminal } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { UiSelect, type SelectOption } from '@/components/ui/select'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { decisionLabel, formatTime } from '@/lib/utils'
import type { CommandRecord, LogEntry } from '@/types'

const center = useCenter()
const { t } = useI18n()

const activePanel = ref<'audit' | 'commands'>('audit')

// ── 审计日志 ─────────────────────────────────────────────────────────────────
const level = ref<'all' | 'audit' | 'info' | 'warn' | 'error'>('all')
const query = ref('')
const expandedAuditId = ref<string | null>(null)

function hasAuditPayload(entry: LogEntry): boolean {
  return Boolean(
    (entry.arguments && Object.keys(entry.arguments).length > 0) || entry.result || entry.command || entry.target
  )
}

function formatJson(value: unknown, pretty = true): string {
  try {
    return pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function toggleExpandAudit(id: string): void {
  expandedAuditId.value = expandedAuditId.value === id ? null : id
}

const levels = computed(() => [
  { value: 'all' as const, label: t('logs.level.all') },
  { value: 'audit' as const, label: t('logs.level.audit') },
  { value: 'info' as const, label: t('logs.level.info') },
  { value: 'warn' as const, label: t('logs.level.warn') },
  { value: 'error' as const, label: t('logs.level.error') }
])

const filtered = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return center.logs.value.filter((entry) => {
    if (level.value !== 'all' && entry.level !== level.value) return false
    if (!keyword) return true
    const argsText = entry.arguments ? formatJson(entry.arguments, false) : ''
    return [entry.tool, entry.message, entry.command, entry.target, entry.decision, argsText, entry.result]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(keyword))
  })
})

const counts = computed(() => {
  const result = { audit: 0, info: 0, warn: 0, error: 0 }
  for (const entry of center.logs.value) result[entry.level] += 1
  return result
})

const auditStats = computed(() => [
  { key: 'audit', label: t('logs.stat.audit'), value: counts.value.audit, tone: 'text-emerald-600' },
  { key: 'info', label: t('logs.stat.info'), value: counts.value.info, tone: 'text-slate-700' },
  { key: 'warn', label: t('logs.stat.warn'), value: counts.value.warn, tone: 'text-amber-600' },
  { key: 'error', label: t('logs.stat.error'), value: counts.value.error, tone: 'text-rose-600' }
])

function levelTone(entry: LogEntry): string {
  if (entry.level === 'error') return 'bg-rose-50 text-rose-700 border-rose-200'
  if (entry.level === 'warn') return 'bg-amber-50 text-amber-700 border-amber-200'
  if (entry.level === 'audit') return 'bg-emerald-50 text-emerald-700 border-emerald-200'
  return 'bg-slate-50 text-slate-600 border-slate-200'
}

function exportJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function exportLogs(): void {
  exportJson(`mcp-center-logs-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`, center.logs.value)
}

// ── 命令执行历史（按日期 JSON） ───────────────────────────────────────────────
const commandDates = ref<string[]>([])
const selectedDate = ref<string>('all')
const commandRecords = ref<CommandRecord[]>([])
const commandQuery = ref('')
const commandLoading = ref(false)
const commandsLoaded = ref(false)
const expandedCommandId = ref<string | null>(null)

const dateOptions = computed<SelectOption<string>[]>(() => [
  { value: 'all', label: t('logs.cmd.allDates') },
  ...commandDates.value.map((day) => ({ value: day, label: `${day}.json` }))
])

const filteredCommands = computed(() => {
  const keyword = commandQuery.value.trim().toLowerCase()
  if (!keyword) return commandRecords.value
  return commandRecords.value.filter((item) =>
    [item.command, item.cwd, item.status, item.outputPreview]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(keyword))
  )
})

const commandCounts = computed(() => {
  const result = { total: commandRecords.value.length, done: 0, failed: 0, running: 0 }
  for (const item of commandRecords.value) {
    if (item.status === 'done') result.done += 1
    else if (item.status === 'running') result.running += 1
    else result.failed += 1
  }
  return result
})

const commandStats = computed(() => [
  { key: 'total', label: t('logs.cmd.stat.total'), value: commandCounts.value.total, tone: 'text-slate-700' },
  { key: 'done', label: t('logs.cmd.stat.done'), value: commandCounts.value.done, tone: 'text-emerald-600' },
  { key: 'failed', label: t('logs.cmd.stat.failed'), value: commandCounts.value.failed, tone: 'text-rose-600' },
  { key: 'running', label: t('logs.cmd.stat.running'), value: commandCounts.value.running, tone: 'text-sky-600' }
])

function commandStatusLabel(item: CommandRecord): string {
  if (item.status === 'running') return t('logs.cmd.status.running')
  if (item.status === 'timeout') return t('logs.cmd.status.timeout')
  if (item.status === 'done') return t('logs.cmd.status.done')
  return item.exitCode !== undefined && item.exitCode !== null
    ? t('logs.cmd.status.failedCode', { code: item.exitCode })
    : t('logs.cmd.status.failed')
}

function commandStatusTone(status: CommandRecord['status']): string {
  if (status === 'done') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  if (status === 'running') return 'border-sky-200 bg-sky-50 text-sky-700'
  if (status === 'timeout') return 'border-amber-200 bg-amber-50 text-amber-700'
  return 'border-rose-200 bg-rose-50 text-rose-700'
}

let commandsRequestSeq = 0

async function loadCommands(): Promise<void> {
  const seq = ++commandsRequestSeq
  const requestedDate = selectedDate.value
  commandLoading.value = true
  try {
    const payload = await center.fetchCommands(requestedDate === 'all' ? undefined : requestedDate, 200)
    if (seq !== commandsRequestSeq) return
    commandDates.value = payload.dates
    commandRecords.value = payload.commands
    commandsLoaded.value = true
    if (requestedDate !== 'all' && !payload.dates.includes(requestedDate)) {
      selectedDate.value = 'all'
    }
  } catch (cause) {
    if (seq !== commandsRequestSeq) return
    center.showToast(cause instanceof Error ? cause.message : t('logs.cmd.loadFailed'))
  } finally {
    if (seq === commandsRequestSeq) commandLoading.value = false
  }
}

function toggleExpand(id: string): void {
  expandedCommandId.value = expandedCommandId.value === id ? null : id
}

function exportCommands(): void {
  const suffix = selectedDate.value === 'all' ? 'recent' : selectedDate.value
  exportJson(`mcp-center-commands-${suffix}.json`, filteredCommands.value)
}

watch(selectedDate, () => {
  if (activePanel.value === 'commands') void loadCommands()
})

watch(activePanel, (tab) => {
  if (tab === 'commands') void loadCommands()
})
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="inline-flex items-center gap-1 rounded-lg bg-secondary p-1">
        <button
          type="button"
          class="rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors"
          :class="
            activePanel === 'audit'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          "
          @click="activePanel = 'audit'"
        >
          {{ t('logs.tab.audit', { count: center.logs.value.length }) }}
        </button>
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors"
          :class="
            activePanel === 'commands'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          "
          @click="activePanel = 'commands'"
        >
          <Terminal class="h-3.5 w-3.5" />
          {{ t('logs.tab.commands') }}<template v-if="commandsLoaded"> ({{ commandCounts.total }})</template>
        </button>
      </div>
    </div>

    <template v-if="activePanel === 'audit'">
      <div class="grid gap-4 sm:grid-cols-4">
        <Card v-for="item in auditStats" :key="item.key" class="p-5">
          <p class="text-xs text-muted-foreground">{{ item.label }}</p>
          <p class="mt-2 text-2xl font-semibold" :class="item.tone">{{ item.value }}</p>
        </Card>
      </div>

      <Card class="overflow-hidden">
        <div class="flex flex-col gap-3 border-b p-4 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex flex-wrap items-center gap-1 rounded-lg bg-secondary p-1">
            <button
              v-for="item in levels"
              :key="item.value"
              class="rounded-md px-3 py-1.5 text-xs font-medium transition-colors"
              :class="
                level === item.value
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              "
              @click="level = item.value"
            >
              {{ item.label }}
            </button>
          </div>
          <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div class="relative">
              <Search
                class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <input
                v-model="query"
                class="field h-8 w-full pl-8 text-xs sm:w-56"
                :placeholder="t('logs.searchPlaceholder')"
              />
            </div>
            <Button variant="outline" size="sm" @click="exportLogs">
              <Download class="h-3.5 w-3.5" />
              {{ t('common.export') }}
            </Button>
            <Button variant="outline" size="sm" class="text-rose-600" @click="center.clearLogs">
              <Eraser class="h-3.5 w-3.5" />
              {{ t('common.clear') }}
            </Button>
          </div>
        </div>

        <div v-if="filtered.length === 0" class="p-10 text-center text-sm text-muted-foreground">
          {{ t('logs.empty') }}
        </div>

        <div v-else class="scroll-thin max-h-[620px] overflow-auto">
          <table class="w-full min-w-[780px] text-left text-xs">
            <thead class="sticky top-0 z-10 bg-card">
              <tr class="border-b text-[10px] uppercase tracking-wider text-muted-foreground">
                <th class="w-8 px-3 py-3 font-medium"></th>
                <th class="px-4 py-3 font-medium">{{ t('logs.col.time') }}</th>
                <th class="px-4 py-3 font-medium">{{ t('logs.col.tool') }}</th>
                <th class="px-4 py-3 font-medium">{{ t('logs.col.operation') }}</th>
                <th class="px-4 py-3 font-medium">{{ t('logs.col.decision') }}</th>
                <th class="px-4 py-3 font-medium">{{ t('logs.col.detail') }}</th>
                <th class="px-4 py-3 text-right font-medium">{{ t('logs.col.duration') }}</th>
              </tr>
            </thead>
            <tbody class="divide-y">
              <template v-for="entry in filtered" :key="entry.id">
                <tr class="cursor-pointer hover:bg-secondary/40" @click="toggleExpandAudit(entry.id)">
                  <td class="px-3 py-3 text-muted-foreground">
                    <ChevronDown v-if="expandedAuditId === entry.id" class="h-3.5 w-3.5" />
                    <ChevronRight v-else-if="hasAuditPayload(entry)" class="h-3.5 w-3.5" />
                  </td>
                  <td class="whitespace-nowrap px-4 py-3 text-[11px] text-muted-foreground">
                    {{ formatTime(entry.time) }}
                  </td>
                  <td class="whitespace-nowrap px-4 py-3">
                    <span class="mono font-medium">{{ entry.tool }}</span>
                  </td>
                  <td class="whitespace-nowrap px-4 py-3 text-muted-foreground">{{ entry.operation }}</td>
                  <td class="whitespace-nowrap px-4 py-3">
                    <span class="rounded-full border px-2 py-0.5 text-[10px]" :class="levelTone(entry)">
                      {{ decisionLabel(entry.decision) }}
                    </span>
                  </td>
                  <td class="max-w-[360px] px-4 py-3">
                    <p class="truncate" :title="entry.message">{{ entry.message }}</p>
                    <code
                      v-if="entry.command"
                      class="mono mt-0.5 block truncate text-[10px] text-muted-foreground"
                      :title="entry.command"
                    >
                      {{ entry.command }}
                    </code>
                    <code
                      v-else-if="entry.target"
                      class="mono mt-0.5 block truncate text-[10px] text-muted-foreground"
                      :title="entry.target"
                    >
                      {{ entry.target }}
                    </code>
                    <code
                      v-else-if="entry.arguments && Object.keys(entry.arguments).length > 0"
                      class="mono mt-0.5 block truncate text-[10px] text-muted-foreground"
                      :title="formatJson(entry.arguments, false)"
                    >
                      {{ formatJson(entry.arguments, false) }}
                    </code>
                  </td>
                  <td class="whitespace-nowrap px-4 py-3 text-right text-[11px] text-muted-foreground">
                    {{ entry.durationMs !== undefined ? `${entry.durationMs} ms` : '—' }}
                  </td>
                </tr>
                <tr v-if="expandedAuditId === entry.id" class="bg-secondary/20">
                  <td colspan="7" class="px-4 py-3">
                    <div class="space-y-3 text-[11px]">
                      <div v-if="entry.command" class="rounded-lg border bg-slate-950 p-3">
                        <p class="text-[10px] uppercase tracking-wider text-slate-400">command</p>
                        <code class="mono mt-1 block break-all text-[11px] text-slate-100">{{ entry.command }}</code>
                      </div>
                      <div v-if="entry.target" class="rounded-lg border bg-secondary/40 p-3">
                        <p class="text-[10px] uppercase tracking-wider text-muted-foreground">target</p>
                        <code class="mono mt-1 block break-all text-[11px] text-foreground">{{ entry.target }}</code>
                      </div>
                      <div v-if="entry.arguments && Object.keys(entry.arguments).length > 0">
                        <p class="mb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                          {{ t('logs.detail.arguments') }}
                        </p>
                        <pre
                          class="mono max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg border bg-secondary/40 p-3 text-[11px] text-foreground"
                          >{{ formatJson(entry.arguments) }}</pre>
                      </div>
                      <div v-if="entry.result">
                        <p class="mb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                          {{ t('logs.detail.result') }}
                        </p>
                        <pre
                          class="mono max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg border bg-slate-950 p-3 text-[11px] text-slate-100"
                          >{{ entry.result }}</pre>
                      </div>
                      <p v-if="!hasAuditPayload(entry)" class="text-muted-foreground">
                        {{ t('logs.detail.noPayload') }}
                      </p>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
        <div class="flex items-center justify-between border-t px-4 py-2.5 text-[11px] text-muted-foreground">
          <span>{{ t('logs.showing', { shown: filtered.length, total: center.logs.value.length }) }}</span>
          <span class="mono">~/.mcp-center/logs/audit-YYYY-MM-DD.json</span>
        </div>
      </Card>
    </template>

    <template v-else>
      <div class="grid gap-4 sm:grid-cols-4">
        <Card v-for="item in commandStats" :key="item.key" class="p-5">
          <p class="text-xs text-muted-foreground">{{ item.label }}</p>
          <p class="mt-2 text-2xl font-semibold" :class="item.tone">{{ item.value }}</p>
        </Card>
      </div>

      <Card class="overflow-hidden">
        <div class="flex flex-col gap-3 border-b p-4 lg:flex-row lg:items-center lg:justify-between">
          <div class="flex flex-wrap items-center gap-2">
            <div class="w-56">
              <UiSelect v-model="selectedDate" :options="dateOptions" :placeholder="t('logs.cmd.selectDate')" />
            </div>
            <Button variant="outline" size="sm" :disabled="commandLoading" @click="loadCommands">
              <RefreshCw class="h-3.5 w-3.5" :class="commandLoading ? 'animate-spin' : ''" />
              {{ t('common.refresh') }}
            </Button>
          </div>
          <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div class="relative">
              <Search
                class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <input
                v-model="commandQuery"
                class="field h-8 w-full pl-8 text-xs sm:w-56"
                :placeholder="t('logs.cmd.searchPlaceholder')"
              />
            </div>
            <Button variant="outline" size="sm" :disabled="filteredCommands.length === 0" @click="exportCommands">
              <Download class="h-3.5 w-3.5" />
              {{ t('logs.cmd.exportJson') }}
            </Button>
          </div>
        </div>

        <div
          v-if="commandLoading && commandRecords.length === 0"
          class="p-10 text-center text-sm text-muted-foreground"
        >
          {{ t('logs.cmd.loading') }}
        </div>
        <div v-else-if="filteredCommands.length === 0" class="p-10 text-center text-sm text-muted-foreground">
          {{ t('logs.cmd.empty') }}
        </div>

        <div v-else class="scroll-thin max-h-[620px] overflow-auto">
          <table class="w-full min-w-[780px] text-left text-xs">
            <thead class="sticky top-0 z-10 bg-card">
              <tr class="border-b text-[10px] uppercase tracking-wider text-muted-foreground">
                <th class="w-8 px-3 py-3 font-medium"></th>
                <th class="px-4 py-3 font-medium">{{ t('logs.col.time') }}</th>
                <th class="px-4 py-3 font-medium">{{ t('logs.cmd.col.mode') }}</th>
                <th class="px-4 py-3 font-medium">{{ t('logs.cmd.col.status') }}</th>
                <th class="px-4 py-3 font-medium">{{ t('logs.cmd.col.command') }}</th>
                <th class="px-4 py-3 text-right font-medium">{{ t('logs.col.duration') }}</th>
              </tr>
            </thead>
            <tbody class="divide-y">
              <template v-for="item in filteredCommands" :key="item.id">
                <tr class="cursor-pointer hover:bg-secondary/40" @click="toggleExpand(item.id)">
                  <td class="px-3 py-3 text-muted-foreground">
                    <ChevronDown v-if="expandedCommandId === item.id" class="h-3.5 w-3.5" />
                    <ChevronRight v-else class="h-3.5 w-3.5" />
                  </td>
                  <td class="whitespace-nowrap px-4 py-3 text-[11px] text-muted-foreground">
                    {{ formatTime(item.time) }}
                  </td>
                  <td class="whitespace-nowrap px-4 py-3">
                    <span class="rounded border bg-secondary/50 px-2 py-0.5 text-[10px] text-muted-foreground">
                      {{ item.mode === 'background' ? t('logs.cmd.mode.bg') : t('logs.cmd.mode.fg') }}
                    </span>
                  </td>
                  <td class="whitespace-nowrap px-4 py-3">
                    <span class="rounded-full border px-2 py-0.5 text-[10px]" :class="commandStatusTone(item.status)">
                      {{ commandStatusLabel(item) }}
                    </span>
                  </td>
                  <td class="max-w-[420px] px-4 py-3">
                    <code class="mono block truncate font-medium text-foreground" :title="item.command">
                      $ {{ item.command }}
                    </code>
                    <p class="mono mt-0.5 truncate text-[10px] text-muted-foreground" :title="item.cwd">
                      {{ item.cwd }}
                    </p>
                  </td>
                  <td class="whitespace-nowrap px-4 py-3 text-right text-[11px] text-muted-foreground">
                    {{ item.durationMs !== undefined ? `${item.durationMs} ms` : '—' }}
                  </td>
                </tr>
                <tr v-if="expandedCommandId === item.id" class="bg-secondary/20">
                  <td colspan="6" class="px-4 py-3">
                    <div class="space-y-2 text-[11px]">
                      <div class="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                        <span
                          >ID: <code class="mono text-foreground">{{ item.id }}</code></span
                        >
                        <span v-if="item.pid"
                          >PID: <code class="mono text-foreground">{{ item.pid }}</code></span
                        >
                        <span>{{ t('logs.cmd.updatedAt', { time: formatTime(item.updatedAt) }) }}</span>
                      </div>
                      <pre
                        v-if="item.outputPreview"
                        class="mono max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg border bg-slate-950 p-3 text-[11px] text-slate-100"
                        >{{ item.outputPreview }}</pre>
                      <p v-else class="text-muted-foreground">{{ t('logs.cmd.noOutput') }}</p>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>

        <div class="flex items-center justify-between border-t px-4 py-2.5 text-[11px] text-muted-foreground">
          <span>{{
            t('logs.cmd.showing', {
              shown: filteredCommands.length,
              total: commandRecords.length,
              days: commandDates.length
            })
          }}</span>
          <span class="mono"
            >~/.mcp-center/commands/{{ selectedDate === 'all' ? 'YYYY-MM-DD' : selectedDate }}.json</span
          >
        </div>
      </Card>
    </template>
  </div>
</template>
