<script lang="ts">
const openModalStack: symbol[] = []

function syncBodyScroll(): void {
  if (typeof document !== 'undefined') {
    document.body.style.overflow = openModalStack.length > 0 ? 'hidden' : ''
  }
}
</script>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from 'vue'
import { X } from 'lucide-vue-next'
import { useI18n } from '@/composables/useI18n'

const { t } = useI18n()

/**
 * 一个够用的弹窗：遮罩 + 居中面板 + Esc 关闭。
 *
 * 没有引入 dialog 库：控制台的「添加 / 编辑 MCP」「分组」「详情」「插件配置」
 * 都只是这一种壳，手写比多一份依赖更好维护。滚动锁在 body 上，避免背景跟着滚。
 */
const props = withDefaults(
  defineProps<{
    open: boolean
    title: string
    description?: string
    width?: 'sm' | 'md' | 'lg' | 'xl'
  }>(),
  { width: 'md' }
)

const emit = defineEmits<{ close: [] }>()

const widths = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-5xl' } as const
const modalToken = Symbol('modal')

function pushModal(): void {
  if (!openModalStack.includes(modalToken)) {
    openModalStack.push(modalToken)
    syncBodyScroll()
  }
}

function popModal(): void {
  const index = openModalStack.indexOf(modalToken)
  if (index !== -1) {
    openModalStack.splice(index, 1)
    syncBodyScroll()
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && props.open && openModalStack[openModalStack.length - 1] === modalToken) {
    emit('close')
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) pushModal()
    else popModal()
  },
  { immediate: true }
)

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  popModal()
})
</script>

<template>
  <Teleport to="body">
    <transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="opacity-0"
      enter-to-class="opacity-100"
      leave-active-class="transition duration-100 ease-in"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="open"
        class="mcp-center-ui fixed inset-0 z-50 overflow-y-auto bg-slate-900/40 p-4 backdrop-blur-[1px] sm:p-8"
        @click.self="emit('close')"
      >
        <div
          class="mx-auto flex max-h-full w-full flex-col overflow-hidden rounded-2xl border bg-card shadow-2xl"
          :class="widths[width]"
          role="dialog"
          aria-modal="true"
        >
          <header class="flex items-start justify-between gap-4 border-b px-5 py-4">
            <div class="min-w-0">
              <h3 class="text-sm font-semibold">{{ title }}</h3>
              <p v-if="description" class="mt-1 text-xs text-muted-foreground">{{ description }}</p>
            </div>
            <button
              type="button"
              class="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              :aria-label="t('common.close')"
              @click="emit('close')"
            >
              <X class="h-4 w-4" />
            </button>
          </header>

          <div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <slot />
          </div>

          <footer
            v-if="$slots.footer"
            class="flex flex-col gap-3 border-t bg-secondary/30 px-5 py-3 sm:flex-row sm:items-center sm:justify-between"
          >
            <slot name="footer" />
          </footer>
        </div>
      </div>
    </transition>
  </Teleport>
</template>
