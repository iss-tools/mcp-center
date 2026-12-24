<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Check, Clock3, ExternalLink, ShieldAlert, Volume2, VolumeX, X } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import {
  bindApprovalSoundUnlock,
  isApprovalSoundEnabled,
  playApprovalSound,
  setApprovalSoundEnabled
} from '@/lib/approval-sound'
import { getDesktopBridge, type ApprovalGrantRoot, type ApprovalRequest } from '@/types'

const props = defineProps<{
  activeTab: string
  overlay?: boolean
}>()

const emit = defineEmits<{
  openApprovals: []
}>()

const center = useCenter()
const { t } = useI18n()
const desktop = getDesktopBridge()
const stackEl = ref<HTMLElement | null>(null)
let resizeObserver: ResizeObserver | undefined
const now = ref(Date.now())
const soundEnabled = ref(isApprovalSoundEnabled())
const dismissedIds = ref<Set<string>>(new Set())

watch(
  () => center.state.value?.config.approvalSound,
  (value) => {
    if (typeof value === 'boolean') {
      soundEnabled.value = value
      setApprovalSoundEnabled(value)
    }
  },
  { immediate: true }
)
const resolvingIds = ref<Set<string>>(new Set())
const windowFocused = ref(typeof document !== 'undefined' ? document.hasFocus() : true)

function handleWindowFocus(): void {
  windowFocused.value = true
}

function handleWindowBlur(): void {
  windowFocused.value = false
}

let clockTimer: ReturnType<typeof setInterval> | undefined
let unsubscribeApproval: (() => void) | undefined
let unbindUnlock: (() => void) | undefined

const MAX_VISIBLE = 3

/**
 * 避免同一条审批在两个地方同时出现：
 * - 在主窗口已停留在「权限审批」页时，不再叠加右下角浮窗；
 * - 在 Electron 模式下主窗口未聚焦时，由独立的桌面悬浮窗接管展示，主窗口内不再重复显示。
 */
const suppressed = computed(() => {
  if (props.overlay) return false
  if (props.activeTab === 'security') return true
  if (desktop && !windowFocused.value) return true
  return false
})

const visibleItems = computed(() =>
  center.pending.value.filter((item) => !dismissedIds.value.has(item.id)).slice(0, MAX_VISIBLE)
)

const overflowCount = computed(() => {
  const total = center.pending.value.filter((item) => !dismissedIds.value.has(item.id)).length
  return Math.max(0, total - MAX_VISIBLE)
})

function operationLabel(value: string): string {
  if (value === 'execute') return t('common.op.execute')
  if (value === 'write') return t('common.op.write')
  if (value === 'delete') return t('common.op.delete')
  return t('common.op.read')
}

function shouldShowArgs(item: ApprovalRequest): boolean {
  const args = item.arguments
  if (!args) return false
  const keys = Object.keys(args)
  if (keys.length === 0) return false
  if (item.command && keys.length === 1 && keys[0] === 'command' && args.command === item.command) {
    return false
  }
  return true
}

function formatArgs(args?: Record<string, unknown>): string {
  if (!args) return ''
  try {
    return JSON.stringify(args, null, 2)
  } catch {
    return String(args)
  }
}

function remaining(item: ApprovalRequest): string {
  const ms = new Date(item.expiresAt).getTime() - now.value
  if (ms <= 0) return t('approvals.expired')
  const seconds = Math.ceil(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function dismiss(id: string): void {
  const next = new Set(dismissedIds.value)
  next.add(id)
  dismissedIds.value = next
  if (props.overlay && center.pending.value.every((item) => next.has(item.id))) {
    void desktop?.dismissApprovalPopup?.()
  }
}

function reportOverlayHeight(): void {
  if (!props.overlay || !stackEl.value) return
  const height = Math.ceil(stackEl.value.getBoundingClientRect().height)
  if (height > 0) {
    void desktop?.resizeApprovalPopup?.(height)
  }
}

async function toggleSound(): Promise<void> {
  const next = !soundEnabled.value
  soundEnabled.value = next
  setApprovalSoundEnabled(next)
  if (next) playApprovalSound(true)
  const saved = await center.saveConfig({ approvalSound: next })
  if (!saved) center.showToast(next ? t('approvals.popup.soundOnLocal') : t('approvals.popup.soundOffLocal'))
}

async function handleDecision(id: string, decision: 'allow' | 'deny', grantRoot?: ApprovalGrantRoot): Promise<void> {
  if (resolvingIds.value.has(id)) return
  const next = new Set(resolvingIds.value)
  next.add(id)
  resolvingIds.value = next
  try {
    await center.resolveApproval(id, decision, grantRoot)
  } finally {
    const cleaned = new Set(resolvingIds.value)
    cleaned.delete(id)
    resolvingIds.value = cleaned
  }
}

function startClock(): void {
  if (clockTimer) return
  now.value = Date.now()
  clockTimer = setInterval(() => {
    now.value = Date.now()
  }, 1000)
}

function stopClock(): void {
  if (!clockTimer) return
  clearInterval(clockTimer)
  clockTimer = undefined
}

watch(
  () => center.pending.value.length > 0,
  (hasPending) => {
    if (hasPending) startClock()
    else stopClock()
  },
  { immediate: true }
)

watch(
  () => [props.overlay, visibleItems.value.length, overflowCount.value],
  () => {
    if (!props.overlay) return
    void nextTick(() => reportOverlayHeight())
  },
  { immediate: true }
)

onMounted(() => {
  unbindUnlock = bindApprovalSoundUnlock()

  if (!props.overlay && typeof window !== 'undefined') {
    window.addEventListener('focus', handleWindowFocus)
    window.addEventListener('blur', handleWindowBlur)
  }

  if (props.overlay && typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => reportOverlayHeight())
    if (stackEl.value) resizeObserver.observe(stackEl.value)
  }

  unsubscribeApproval = center.onApproval((approval) => {
    if (dismissedIds.value.has(approval.id)) {
      const next = new Set(dismissedIds.value)
      next.delete(approval.id)
      dismissedIds.value = next
    }
    if (!soundEnabled.value) return
    // Electron 模式下避免主窗口与桌面悬浮窗重复播放提示音：
    // 悬浮窗仅在可见时发声，主窗口仅在聚焦时发声；非 Electron 浏览器直接发声。
    if (desktop) {
      if (props.overlay) {
        if (!document.hidden) playApprovalSound()
      } else if (document.hasFocus()) {
        playApprovalSound()
      }
    } else {
      playApprovalSound()
    }
  })
})

onUnmounted(() => {
  stopClock()
  if (!props.overlay && typeof window !== 'undefined') {
    window.removeEventListener('focus', handleWindowFocus)
    window.removeEventListener('blur', handleWindowBlur)
  }
  resizeObserver?.disconnect()
  resizeObserver = undefined
  unsubscribeApproval?.()
  unbindUnlock?.()
})

watch(stackEl, (el) => {
  if (!props.overlay || !resizeObserver) return
  resizeObserver.disconnect()
  if (el) {
    resizeObserver.observe(el)
    reportOverlayHeight()
  }
})
</script>

<template>
  <div
    v-if="!suppressed && visibleItems.length > 0"
    ref="stackEl"
    :class="
      props.overlay
        ? 'flex w-full flex-col items-end gap-2.5 p-2'
        : 'pointer-events-none fixed bottom-5 left-4 right-4 z-50 flex flex-col items-end gap-3 sm:left-auto sm:right-5 sm:w-[400px]'
    "
    role="region"
    :aria-label="t('approvals.popup.aria')"
  >
    <TransitionGroup
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="translate-y-3 scale-95 opacity-0"
      enter-to-class="translate-y-0 scale-100 opacity-100"
      leave-active-class="transition duration-150 ease-in"
      leave-from-class="translate-y-0 scale-100 opacity-100"
      leave-to-class="translate-y-2 scale-95 opacity-0"
      move-class="transition duration-200 ease-out"
    >
      <div
        v-for="item in visibleItems"
        :key="item.id"
        class="pointer-events-auto w-full overflow-hidden rounded-xl border border-amber-300/80 bg-card shadow-xl ring-1 ring-black/5"
      >
        <div class="flex items-center justify-between gap-2 border-b border-amber-200/70 bg-amber-50/80 px-3.5 py-2.5">
          <div class="flex min-w-0 items-center gap-2">
            <ShieldAlert class="h-4 w-4 shrink-0 text-amber-600" />
            <span
              class="shrink-0 rounded-full border border-amber-200 bg-white px-2 py-0.5 text-[10px] font-medium text-amber-700"
            >
              {{ operationLabel(item.operation) }}
            </span>
            <span class="mono truncate text-xs font-medium text-foreground">{{ item.tool }}</span>
          </div>

          <div class="flex shrink-0 items-center gap-1">
            <span class="flex items-center gap-1 pr-1 text-[11px] font-medium text-amber-700">
              <Clock3 class="h-3 w-3" />
              {{ remaining(item) }}
            </span>
            <button
              type="button"
              class="rounded-md p-1 text-muted-foreground transition-colors hover:bg-amber-100/80 hover:text-foreground"
              :title="soundEnabled ? t('approvals.popup.muteSound') : t('approvals.popup.unmuteSound')"
              :aria-label="soundEnabled ? t('approvals.popup.muteSound') : t('approvals.popup.unmuteSound')"
              @click="toggleSound"
            >
              <Volume2 v-if="soundEnabled" class="h-3.5 w-3.5" />
              <VolumeX v-else class="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              class="rounded-md p-1 text-muted-foreground transition-colors hover:bg-amber-100/80 hover:text-foreground"
              :title="t('approvals.popup.dismiss')"
              :aria-label="t('approvals.popup.dismiss')"
              @click="dismiss(item.id)"
            >
              <X class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div class="space-y-2.5 p-3.5">
          <p class="text-xs leading-relaxed text-foreground">{{ item.reason }}</p>

          <div v-if="item.command" class="max-h-24 overflow-auto rounded-lg border bg-slate-950 px-2.5 py-2">
            <code class="mono block break-all text-[11px] text-slate-100">{{ item.command }}</code>
          </div>
          <div v-else-if="item.targetPath" class="max-h-20 overflow-auto rounded-lg border bg-secondary/50 px-2.5 py-2">
            <code class="mono block break-all text-[11px] text-foreground">{{ item.targetPath }}</code>
          </div>
          <div v-if="shouldShowArgs(item)" class="rounded-lg border bg-secondary/40 px-2.5 py-2">
            <p class="text-[10px] font-medium text-muted-foreground">{{ t('approvals.arguments') }}</p>
            <pre class="mono mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all text-[11px] text-foreground">{{
              formatArgs(item.arguments)
            }}</pre>
          </div>

          <div class="flex items-center justify-between gap-2 pt-0.5">
            <button
              v-if="props.activeTab !== 'security'"
              type="button"
              class="inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              @click="emit('openApprovals')"
            >
              <ExternalLink class="h-3 w-3" />
              {{ t('approvals.popup.details') }}
            </button>
            <span v-else class="mono min-w-0 truncate text-[10px] text-muted-foreground" :title="item.cwd">
              {{ item.cwd }}
            </span>

            <div class="flex flex-wrap items-center justify-end gap-1.5">
              <Button
                variant="outline"
                size="sm"
                class="h-7 px-2 text-xs text-rose-600"
                :disabled="resolvingIds.has(item.id)"
                @click="handleDecision(item.id, 'deny')"
              >
                <X class="h-3.5 w-3.5" />
                {{ t('approvals.deny') }}
              </Button>
              <Button
                v-if="item.targetPath"
                variant="outline"
                size="sm"
                class="h-7 px-2 text-[11px]"
                :disabled="resolvingIds.has(item.id)"
                @click="handleDecision(item.id, 'allow', { scope: 'session' })"
              >
                {{ t('approvals.trustSessionDir') }}
              </Button>
              <Button
                v-if="item.targetPath"
                variant="outline"
                size="sm"
                class="h-7 px-2 text-[11px]"
                :disabled="resolvingIds.has(item.id)"
                @click="handleDecision(item.id, 'allow', { scope: 'permanent' })"
              >
                {{ t('approvals.trustPermanentDir') }}
              </Button>
              <Button
                size="sm"
                class="h-7 px-2.5 text-xs"
                :disabled="resolvingIds.has(item.id)"
                @click="handleDecision(item.id, 'allow')"
              >
                <Check class="h-3.5 w-3.5" />
                {{ t('approvals.allowOnce') }}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </TransitionGroup>

    <button
      v-if="overflowCount > 0"
      type="button"
      class="pointer-events-auto rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800 shadow-md transition-colors hover:bg-amber-100"
      @click="emit('openApprovals')"
    >
      {{ t('approvals.popup.overflow', { count: overflowCount }) }}
    </button>
  </div>
</template>
