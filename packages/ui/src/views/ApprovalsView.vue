<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { Check, Clock3, ShieldAlert, ShieldCheck, X } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import { formatTime } from '@/lib/utils'
import type { ApprovalRequest } from '@/types'

const center = useCenter()
const { t } = useI18n()
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined

const pending = computed(() => center.pending.value)
const history = computed(() => center.history.value)

function startClock(): void {
  if (timer) return
  now.value = Date.now()
  timer = setInterval(() => (now.value = Date.now()), 1000)
}

function stopClock(): void {
  if (!timer) return
  clearInterval(timer)
  timer = undefined
}

watch(
  () => pending.value.length > 0,
  (hasPending) => {
    if (hasPending) startClock()
    else stopClock()
  },
  { immediate: true }
)

onMounted(() => {
  void center.refreshApprovalHistory()
})
onUnmounted(() => {
  stopClock()
})

function remaining(item: ApprovalRequest): string {
  const ms = new Date(item.expiresAt).getTime() - now.value
  if (ms <= 0) return t('approvals.expired')
  const seconds = Math.ceil(ms / 1000)
  if (seconds < 60) return t('approvals.expiresInSec', { sec: seconds })
  return t('approvals.expiresInMin', { min: Math.floor(seconds / 60), sec: seconds % 60 })
}

function operationLabel(value: string): string {
  if (value === 'execute') return t('common.op.execute')
  if (value === 'write') return t('common.op.write')
  if (value === 'delete') return t('common.op.delete')
  return t('common.op.read')
}

function statusTone(status: string): string {
  if (status === 'allowed') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  if (status === 'denied') return 'border-rose-200 bg-rose-50 text-rose-700'
  if (status === 'expired') return 'border-slate-200 bg-slate-50 text-slate-600'
  return 'border-amber-200 bg-amber-50 text-amber-700'
}

function hasArgs(args?: Record<string, unknown>): boolean {
  return Boolean(args && Object.keys(args).length > 0)
}

function formatArgs(args?: Record<string, unknown>, pretty = true): string {
  if (!args) return ''
  try {
    return pretty ? JSON.stringify(args, null, 2) : JSON.stringify(args)
  } catch {
    return String(args)
  }
}

const expandedHistoryId = ref<string | null>(null)
function toggleHistory(id: string): void {
  expandedHistoryId.value = expandedHistoryId.value === id ? null : id
}
</script>

<template>
  <div class="space-y-6">
    <Card
      class="flex flex-col gap-4 border-amber-200/70 bg-amber-50/40 p-5 sm:flex-row sm:items-center sm:justify-between"
    >
      <div class="flex gap-3">
        <div
          class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-amber-200 bg-white text-amber-600"
        >
          <ShieldAlert class="h-5 w-5" />
        </div>
        <div>
          <h2 class="text-sm font-semibold">{{ t('approvals.bannerTitle') }}</h2>
          <p class="mt-1 text-xs text-muted-foreground">{{ t('approvals.bannerDesc') }}</p>
        </div>
      </div>
      <div class="text-xs text-muted-foreground">
        {{ t('approvals.pendingCount') }}
        <span class="text-base font-semibold text-foreground">{{ pending.length }}</span>
        {{ t('approvals.pendingUnit') }}
      </div>
    </Card>

    <section class="space-y-4">
      <div v-if="pending.length === 0" class="rounded-xl border border-dashed bg-card p-10 text-center">
        <ShieldCheck class="mx-auto h-8 w-8 text-emerald-500" />
        <p class="mt-3 text-sm font-medium">{{ t('approvals.emptyTitle') }}</p>
        <p class="mt-1 text-xs text-muted-foreground">{{ t('approvals.emptyDesc') }}</p>
      </div>

      <Card v-for="item in pending" :key="item.id" class="overflow-hidden">
        <div class="flex flex-col gap-4 p-5">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div class="flex flex-wrap items-center gap-2">
                <span
                  class="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700"
                >
                  {{ operationLabel(item.operation) }}
                </span>
                <span class="mono text-xs font-medium">{{ item.tool }}</span>
                <span class="text-[11px] text-muted-foreground">{{ formatTime(item.createdAt) }}</span>
              </div>
              <p class="mt-2 text-sm">{{ item.reason }}</p>
            </div>
            <div class="flex items-center gap-1.5 text-xs text-amber-700">
              <Clock3 class="h-3.5 w-3.5" />
              {{ remaining(item) }}
            </div>
          </div>

          <div v-if="item.command" class="rounded-lg border bg-slate-950 p-3">
            <p class="text-[10px] uppercase tracking-wider text-slate-400">command</p>
            <code class="mono mt-1 block break-all text-xs text-slate-100">{{ item.command }}</code>
          </div>
          <div v-if="item.targetPath" class="rounded-lg border bg-secondary/40 p-3">
            <p class="text-[10px] uppercase tracking-wider text-muted-foreground">target</p>
            <code class="mono mt-1 block break-all text-xs">{{ item.targetPath }}</code>
          </div>
          <div v-if="hasArgs(item.arguments)" class="rounded-lg border bg-secondary/40 p-3">
            <p class="text-[10px] uppercase tracking-wider text-muted-foreground">{{ t('approvals.arguments') }}</p>
            <pre class="mono mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs">{{
              formatArgs(item.arguments)
            }}</pre>
          </div>

          <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p class="mono min-w-0 truncate text-[10px] text-muted-foreground">cwd: {{ item.cwd }}</p>
            <div class="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                class="text-rose-600"
                :disabled="center.busy.value"
                @click="center.resolveApproval(item.id, 'deny')"
              >
                <X class="h-3.5 w-3.5" />
                {{ t('approvals.deny') }}
              </Button>
              <Button
                v-if="item.targetPath"
                variant="outline"
                size="sm"
                :disabled="center.busy.value"
                @click="center.resolveApproval(item.id, 'allow', { scope: 'session' })"
              >
                {{ t('approvals.trustSessionDir') }}
              </Button>
              <Button
                v-if="item.targetPath"
                variant="outline"
                size="sm"
                :disabled="center.busy.value"
                @click="center.resolveApproval(item.id, 'allow', { scope: 'permanent' })"
              >
                {{ t('approvals.trustPermanentDir') }}
              </Button>
              <Button size="sm" :disabled="center.busy.value" @click="center.resolveApproval(item.id, 'allow')">
                <Check class="h-3.5 w-3.5" />
                {{ t('approvals.allowOnce') }}
              </Button>
            </div>
          </div>
        </div>
      </Card>
    </section>

    <Card class="overflow-hidden">
      <div class="border-b p-5">
        <h3 class="text-sm font-semibold">{{ t('approvals.historyTitle') }}</h3>
        <p class="mt-1 text-xs text-muted-foreground">{{ t('approvals.historyDesc') }}</p>
      </div>
      <div v-if="history.length === 0" class="p-5 text-sm text-muted-foreground">{{ t('approvals.historyEmpty') }}</div>
      <div v-else class="divide-y">
        <div
          v-for="item in history"
          :key="`${item.id}-history`"
          class="cursor-pointer p-4 transition-colors hover:bg-secondary/30"
          @click="toggleHistory(item.id)"
        >
          <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="rounded-full border px-2 py-0.5 text-[10px]" :class="statusTone(item.status)">
                  {{
                    item.status === 'allowed'
                      ? t('approvals.status.allowed')
                      : item.status === 'denied'
                        ? t('approvals.status.denied')
                        : t('approvals.status.expired')
                  }}
                </span>
                <span class="mono text-xs">{{ item.tool }}</span>
                <span class="text-[11px] text-muted-foreground">{{ formatTime(item.createdAt) }}</span>
              </div>
              <p
                class="mt-1 truncate text-xs text-muted-foreground"
                :title="
                  item.command ||
                  item.targetPath ||
                  (hasArgs(item.arguments) ? formatArgs(item.arguments, false) : item.reason)
                "
              >
                {{
                  item.command ||
                  item.targetPath ||
                  (hasArgs(item.arguments) ? formatArgs(item.arguments, false) : item.reason)
                }}
              </p>
            </div>
            <span class="shrink-0 text-[10px] text-muted-foreground">{{ operationLabel(item.operation) }}</span>
          </div>
          <div
            v-if="expandedHistoryId === item.id && hasArgs(item.arguments)"
            class="mt-3 rounded-lg border bg-secondary/40 p-3"
          >
            <p class="text-[10px] uppercase tracking-wider text-muted-foreground">{{ t('approvals.arguments') }}</p>
            <pre class="mono mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs">{{
              formatArgs(item.arguments)
            }}</pre>
          </div>
        </div>
      </div>
    </Card>
  </div>
</template>
