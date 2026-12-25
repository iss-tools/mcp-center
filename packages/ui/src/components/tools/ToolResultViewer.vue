<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Volume2,
  X
} from 'lucide-vue-next'
import CodeDiffRenderer from '@/components/tools/renderers/CodeDiffRenderer.vue'
import TableRenderer from '@/components/tools/renderers/TableRenderer.vue'
import { Button } from '@/components/ui/button'
import { useCenter } from '@/composables/useCenter'
import { useI18n } from '@/composables/useI18n'
import {
  extractOutputArtifacts,
  extractResultSummary,
  hasRichArtifacts,
  type AudioArtifact,
  type DiffArtifact,
  type ImageArtifact,
  type PdfArtifact,
  type SubtitleArtifact,
  type TableArtifact,
  type TerminalArtifact
} from '@/lib/tool-debug/output-pipeline'
import { formatBytes, formatDurationMs, redactLongBase64 } from '@/lib/tool-debug/schema-parser'
import type { SubtitlePreviewItem } from '@/lib/tool-results'
import type { ToolCallResponse } from '@/types'

const props = defineProps<{
  result: ToolCallResponse
  apiBase: string
  compact?: boolean
}>()

const center = useCenter()
const { t } = useI18n()

const artifacts = computed(() => extractOutputArtifacts(props.result.result, props.apiBase))
const summaryEntries = computed(() => extractResultSummary(props.result.result))
const audioArtifacts = computed(() => artifacts.value.filter((a): a is AudioArtifact => a.kind === 'audio'))
const imageArtifacts = computed(() => artifacts.value.filter((a): a is ImageArtifact => a.kind === 'image'))
const pdfArtifacts = computed(() => artifacts.value.filter((a): a is PdfArtifact => a.kind === 'pdf'))
const subtitleArtifacts = computed(() => artifacts.value.filter((a): a is SubtitleArtifact => a.kind === 'subtitle'))
const tableArtifacts = computed(() => artifacts.value.filter((a): a is TableArtifact => a.kind === 'table'))
const diffArtifacts = computed(() => artifacts.value.filter((a): a is DiffArtifact => a.kind === 'diff'))
const terminalArtifacts = computed(() => artifacts.value.filter((a): a is TerminalArtifact => a.kind === 'terminal'))

const activeTab = ref<'preview' | 'json' | 'raw'>('preview')
const expandedPdfs = ref<Record<string, boolean>>({})
const lightboxImage = ref<ImageArtifact | null>(null)

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && lightboxImage.value) {
    lightboxImage.value = null
  }
}

watch(lightboxImage, (val) => {
  if (typeof window === 'undefined') return
  if (val) {
    window.addEventListener('keydown', onKeydown)
  } else {
    window.removeEventListener('keydown', onKeydown)
  }
})

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onKeydown)
  }
})

watch(
  () => props.result,
  () => {
    activeTab.value = hasRichArtifacts(artifacts.value) ? 'preview' : 'json'
    expandedPdfs.value = {}
    lightboxImage.value = null
  },
  { immediate: true }
)

const contents = computed(() => props.result.result.content ?? [])

function prettyText(text: string): string {
  try {
    return JSON.stringify(redactLongBase64(JSON.parse(text)), null, 2)
  } catch {
    return text
  }
}

const jsonBlocks = computed<Array<{ id: string; label: string; text: string }>>(() => {
  const blocks: Array<{ id: string; label: string; text: string }> = []
  let structuredStr = ''
  if (props.result.result.structuredContent !== undefined) {
    structuredStr = JSON.stringify(redactLongBase64(props.result.result.structuredContent), null, 2)
    blocks.push({ id: 'structured', label: 'structuredContent', text: structuredStr })
  }
  contents.value.forEach((item, idx) => {
    if (item.type !== 'text') return
    const formatted = prettyText(item.text ?? '')
    if (!formatted.trim()) return
    // MCP 规范下带 outputSchema 的工具会在 text 中回填与 structuredContent 相同的 JSON，此处去重
    if (structuredStr && formatted.trim() === structuredStr.trim()) return
    blocks.push({ id: `text-${idx}`, label: `content[${idx}]`, text: formatted })
  })
  return blocks
})

const rawJson = computed(() => JSON.stringify(redactLongBase64(props.result.result), null, 2))

function downloadSubtitle(item: SubtitlePreviewItem): void {
  const blob = new Blob([item.content], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = item.downloadName
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

function togglePdf(id: string): void {
  expandedPdfs.value = { ...expandedPdfs.value, [id]: !expandedPdfs.value[id] }
}
</script>

<template>
  <div class="overflow-hidden rounded-lg border">
    <div
      class="flex flex-wrap items-center gap-2 border-b text-[11px]"
      :class="
        compact
          ? 'bg-secondary/30 px-2.5 py-1.5'
          : result.ok
            ? 'bg-emerald-50 px-3 py-2 text-emerald-800'
            : 'bg-amber-50 px-3 py-2 text-amber-800'
      "
    >
      <template v-if="!compact">
        <component :is="result.ok ? Check : AlertTriangle" class="h-3.5 w-3.5" />
        <span class="font-medium">{{ result.ok ? t('tools.result.ok') : t('tools.result.err') }}</span>
        <span class="text-[10px] opacity-80">{{ result.durationMs }} ms</span>
        <span class="mono text-[10px] opacity-80">
          {{ result.target.endpoint ? `/mcp/${result.target.endpoint}` : result.target.qualified }}
        </span>
      </template>

      <div class="flex items-center gap-1.5" :class="compact ? 'w-full justify-between' : 'ml-auto'">
        <div class="flex gap-0.5 rounded-md border border-current/15 bg-background/70 p-0.5">
          <button
            type="button"
            class="rounded px-2 py-0.5 text-[10px] font-medium transition-colors"
            :class="
              activeTab === 'preview'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-secondary'
            "
            @click="activeTab = 'preview'"
          >
            {{ t('tools.result.tabPreview') }}
          </button>
          <button
            type="button"
            class="rounded px-2 py-0.5 text-[10px] font-medium transition-colors"
            :class="
              activeTab === 'json' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'
            "
            @click="activeTab = 'json'"
          >
            {{ t('tools.result.tabJson') }}
          </button>
          <button
            type="button"
            class="rounded px-2 py-0.5 text-[10px] font-medium transition-colors"
            :class="
              activeTab === 'raw' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-secondary'
            "
            @click="activeTab = 'raw'"
          >
            {{ t('tools.result.tabRaw') }}
          </button>
        </div>
        <Button
          variant="ghost"
          size="sm"
          class="h-6 px-1.5 text-[10px]"
          @click="center.copyText(JSON.stringify(result.result, null, 2), t('common.copiedResult'))"
        >
          <Copy class="h-3 w-3" />{{ t('common.copy') }}
        </Button>
      </div>
    </div>

    <!-- Preview Tab -->
    <div v-if="activeTab === 'preview'" class="space-y-3 p-3">
      <!-- Scalar Summary Badges -->
      <div v-if="artifacts.length && summaryEntries.length" class="flex flex-wrap gap-1.5">
        <button
          v-for="entry in summaryEntries"
          :key="entry.key"
          type="button"
          class="inline-flex max-w-full items-center gap-1 rounded-md border bg-secondary/40 px-2 py-0.5 text-[10px] hover:bg-secondary"
          :title="`${entry.key}: ${entry.value}`"
          @click="center.copyText(entry.value, t('common.copiedResult'))"
        >
          <span class="mono text-muted-foreground">{{ entry.key }}:</span>
          <span class="mono max-w-[180px] truncate font-medium text-foreground">{{ entry.value }}</span>
        </button>
      </div>

      <!-- Audio -->
      <div v-if="audioArtifacts.length" class="space-y-2">
        <div v-for="art in audioArtifacts" :key="art.id" class="space-y-2 rounded-lg border bg-secondary/30 p-2.5">
          <div class="flex flex-wrap items-center gap-2 text-[11px]">
            <Volume2 class="h-3.5 w-3.5 shrink-0 text-primary" />
            <span class="mono truncate font-medium text-foreground" :title="art.item.filePath ?? art.item.label">
              {{ art.item.label }}
            </span>
            <span v-if="art.item.durationMs" class="text-[10px] text-muted-foreground">
              {{ formatDurationMs(art.item.durationMs) }}
            </span>
            <span v-if="art.item.bytes" class="text-[10px] text-muted-foreground">
              {{ formatBytes(art.item.bytes) }}
            </span>
            <a
              :href="art.item.downloadUrl"
              :download="art.item.downloadName"
              class="ml-auto inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-[10px] font-medium text-foreground hover:bg-secondary"
            >
              <Download class="h-3 w-3" />
              {{ t('tools.audio.download') }}
            </a>
          </div>
          <audio :src="art.item.src" controls preload="metadata" class="h-8 w-full" />
        </div>
      </div>

      <!-- Images -->
      <div v-if="imageArtifacts.length" class="grid gap-2 sm:grid-cols-2">
        <div v-for="img in imageArtifacts" :key="img.id" class="overflow-hidden rounded-lg border bg-secondary/20 p-2">
          <div class="mb-1.5 flex items-center gap-1.5 text-[11px]">
            <ImageIcon class="h-3.5 w-3.5 shrink-0 text-primary" />
            <span class="mono truncate text-[10px] text-foreground" :title="img.filePath ?? img.downloadName">
              {{ img.downloadName }}
            </span>
            <a
              :href="img.downloadUrl"
              :download="img.downloadName"
              class="ml-auto inline-flex items-center gap-1 rounded border bg-background px-1.5 py-0.5 text-[10px] hover:bg-secondary"
            >
              <Download class="h-3 w-3" />
              {{ t('tools.image.download') }}
            </a>
          </div>
          <button
            type="button"
            class="block w-full overflow-hidden rounded border bg-background/80"
            @click="lightboxImage = img"
          >
            <img :src="img.src" :alt="img.alt" class="mx-auto max-h-56 object-contain" />
          </button>
        </div>
      </div>

      <!-- PDFs -->
      <div v-if="pdfArtifacts.length" class="space-y-2">
        <div v-for="pdf in pdfArtifacts" :key="pdf.id" class="space-y-2 rounded-lg border bg-secondary/30 p-2.5">
          <div class="flex flex-wrap items-center gap-2 text-[11px]">
            <FileText class="h-3.5 w-3.5 shrink-0 text-primary" />
            <span class="mono truncate font-medium text-foreground" :title="pdf.filePath">{{ pdf.downloadName }}</span>
            <div class="ml-auto flex items-center gap-1.5">
              <Button type="button" variant="outline" size="sm" class="h-6 px-2 text-[10px]" @click="togglePdf(pdf.id)">
                <component :is="expandedPdfs[pdf.id] ? EyeOff : Eye" class="h-3 w-3" />
                {{ expandedPdfs[pdf.id] ? t('tools.pdf.hide') : t('tools.pdf.preview') }}
              </Button>
              <a
                :href="pdf.downloadUrl"
                :download="pdf.downloadName"
                class="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-0.5 text-[10px] font-medium text-foreground hover:bg-secondary"
              >
                <Download class="h-3 w-3" />
                {{ t('tools.subtitle.download') }}
              </a>
            </div>
          </div>
          <iframe
            v-if="expandedPdfs[pdf.id]"
            :src="pdf.src"
            class="h-96 w-full rounded border bg-background"
            :title="pdf.downloadName"
          />
        </div>
      </div>

      <!-- Subtitles -->
      <div v-if="subtitleArtifacts.length" class="flex flex-wrap items-center gap-2">
        <div
          v-for="sub in subtitleArtifacts"
          :key="sub.id"
          class="inline-flex items-center gap-1.5 rounded-md border bg-secondary/30 px-2 py-1 text-[11px]"
        >
          <FileText class="h-3.5 w-3.5 text-muted-foreground" />
          <span class="mono text-[10px] font-medium">{{ sub.item.label }}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-5 px-1.5 text-[10px]"
            @click="center.copyText(sub.item.content, t('common.copiedResult'))"
          >
            <Copy class="h-3 w-3" />
            {{ t('tools.subtitle.copy') }}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-5 px-1.5 text-[10px]"
            @click="downloadSubtitle(sub.item)"
          >
            <Download class="h-3 w-3" />
            {{ t('tools.subtitle.download') }}
          </Button>
        </div>
      </div>

      <!-- Terminal ASCII / UTF-8 Art -->
      <div v-for="term in terminalArtifacts" :key="term.id" class="overflow-hidden rounded-lg border bg-secondary/20">
        <div class="flex items-center justify-between border-b bg-secondary/40 px-2.5 py-1.5 text-[11px]">
          <span class="mono font-medium text-foreground">{{ term.title }}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-5 px-1.5 text-[10px]"
            @click="center.copyText(term.content, t('common.copiedResult'))"
          >
            <Copy class="h-3 w-3" />{{ t('common.copy') }}
          </Button>
        </div>
        <pre
          class="mono max-h-96 overflow-auto whitespace-pre bg-zinc-950 p-3 text-[11px] leading-none text-zinc-100"
          >{{ term.content }}</pre>
      </div>

      <!-- Diffs -->
      <CodeDiffRenderer v-for="diff in diffArtifacts" :key="diff.id" :artifact="diff" />

      <!-- Tables -->
      <TableRenderer v-for="table in tableArtifacts" :key="table.id" :artifact="table" />

      <!-- Fallback text when no rich artifacts exist -->
      <template v-if="!artifacts.length">
        <div v-for="(item, index) in contents" :key="index">
          <pre
            v-if="item.type === 'text'"
            class="mono max-h-72 overflow-auto whitespace-pre-wrap break-all rounded bg-secondary/50 p-2.5 text-[11px] leading-relaxed"
            >{{ prettyText(item.text ?? '') }}</pre>
          <p v-else class="rounded bg-secondary/50 p-2.5 text-[11px] text-muted-foreground">
            {{
              t('tools.result.nonText', {
                type: item.type,
                mime: item.mimeType ? ` (${item.mimeType})` : ''
              })
            }}
          </p>
        </div>
        <p v-if="!contents.length" class="text-[11px] text-muted-foreground">
          {{ t('tools.result.noContent') }}
        </p>
      </template>
    </div>

    <!-- JSON Tab -->
    <div v-else-if="activeTab === 'json'" class="space-y-2 p-3">
      <div v-for="block in jsonBlocks" :key="block.id" class="space-y-1">
        <p v-if="jsonBlocks.length > 1" class="mono text-[10px] font-medium text-muted-foreground">{{ block.label }}</p>
        <pre
          class="mono max-h-96 overflow-auto whitespace-pre-wrap break-all rounded bg-secondary/50 p-2.5 text-[11px] leading-relaxed"
          >{{ block.text }}</pre>
      </div>
      <p v-if="!jsonBlocks.length" class="text-[11px] text-muted-foreground">
        {{ t('tools.result.noContent') }}
      </p>
    </div>

    <!-- Raw Tab -->
    <div v-else class="p-3">
      <pre
        class="mono max-h-96 overflow-auto whitespace-pre-wrap break-all rounded bg-secondary/50 p-2.5 text-[11px] leading-relaxed"
        >{{ rawJson }}</pre>
    </div>

    <!-- Lightbox modal for image zoom -->
    <Teleport to="body">
      <div
        v-if="lightboxImage"
        class="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4"
        @click.self="lightboxImage = null"
      >
        <div class="relative max-h-[90vh] max-w-[90vw] rounded-lg bg-background p-2 shadow-xl">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="absolute right-2 top-2 h-7 w-7 bg-background/80 p-0"
            @click="lightboxImage = null"
          >
            <X class="h-4 w-4" />
          </Button>
          <img
            :src="lightboxImage.src"
            :alt="lightboxImage.alt"
            class="max-h-[82vh] max-w-[85vw] rounded object-contain"
          />
        </div>
      </div>
    </Teleport>
  </div>
</template>
