import type { ToolCallResponse } from '@/types'
import {
  extractAudioItems,
  extractCallPayload,
  extractSubtitleItems,
  type AudioPreviewItem,
  type SubtitlePreviewItem
} from '../tool-results'

export interface ImageArtifact {
  kind: 'image'
  id: string
  src: string
  downloadUrl: string
  downloadName: string
  alt: string
  filePath?: string
}

export interface AudioArtifact {
  kind: 'audio'
  id: string
  item: AudioPreviewItem
}

export interface SubtitleArtifact {
  kind: 'subtitle'
  id: string
  item: SubtitlePreviewItem
}

export interface PdfArtifact {
  kind: 'pdf'
  id: string
  src: string
  downloadUrl: string
  downloadName: string
  filePath: string
}

export interface TableArtifact {
  kind: 'table'
  id: string
  title: string
  columns: string[]
  rows: Array<Record<string, unknown>>
  totalCount: number
}

export interface DiffArtifact {
  kind: 'diff'
  id: string
  title: string
  content: string
}

export interface TerminalArtifact {
  kind: 'terminal'
  id: string
  title: string
  content: string
}

export type OutputArtifact =
  AudioArtifact | ImageArtifact | PdfArtifact | SubtitleArtifact | TableArtifact | DiffArtifact | TerminalArtifact

export interface SummaryEntry {
  key: string
  value: string
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i
const PDF_EXT_RE = /\.pdf$/i
const MEDIA_PATH_KEYS = ['imagePath', 'outputPath', 'path', 'file', 'pdfPath', 'dest'] as const
const BATCH_ARRAY_KEYS = ['items', 'files', 'images', 'results', 'outputs'] as const
const SUMMARY_SKIP_KEY_RE =
  /^(srt|vtt|mergedSrt|mergedVtt|realignedSrt|diff|patch|dataUri|base64|audioBase64|svg|terminal)$/i
const TABLE_SKIP_KEY_RE = /^(dataUri|svg|terminal)$/i

const PREFERRED_TABLE_COLUMNS = [
  'shortName',
  'id',
  'name',
  'title',
  'format',
  'locale',
  'gender',
  'language',
  'path',
  'file',
  'status',
  'ok',
  'voice',
  'speaker',
  'type',
  'size',
  'bytes',
  'durationMs',
  'url',
  'summary',
  'text',
  'error'
]

function baseNameOf(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  return idx >= 0 ? filePath.slice(idx + 1) : filePath
}

function extFromImageMime(mime: string): string {
  const lower = mime.toLowerCase().split(';')[0]?.trim() ?? ''
  if (lower === 'image/svg+xml') return 'svg'
  if (lower === 'image/jpeg' || lower === 'image/jpg') return 'jpg'
  if (lower === 'image/webp') return 'webp'
  if (lower === 'image/gif') return 'gif'
  if (lower === 'image/bmp') return 'bmp'
  return 'png'
}

function extFromDataUri(dataUri: string): string {
  const match = /^data:([^;,]+)/i.exec(dataUri)
  return match ? extFromImageMime(match[1] ?? 'image/png') : 'png'
}

function buildMediaUrl(apiBase: string, filePath: string, download = false): string {
  const cleanBase = apiBase.replace(/\/+$/, '')
  return `${cleanBase}/api/tools/media?path=${encodeURIComponent(filePath)}${download ? '&download=1' : ''}`
}

function pickTableColumns(rows: ReadonlyArray<Record<string, unknown>>, maxCols = 8): string[] {
  const freq = new Map<string, number>()
  for (const row of rows.slice(0, 30)) {
    for (const [k, v] of Object.entries(row)) {
      if (v === undefined) continue
      if (/base64/i.test(k) || TABLE_SKIP_KEY_RE.test(k)) continue
      freq.set(k, (freq.get(k) ?? 0) + 1)
    }
  }
  const keys = Array.from(freq.keys())
  keys.sort((a, b) => {
    const pa = PREFERRED_TABLE_COLUMNS.indexOf(a)
    const pb = PREFERRED_TABLE_COLUMNS.indexOf(b)
    if (pa >= 0 && pb >= 0) return pa - pb
    if (pa >= 0) return -1
    if (pb >= 0) return 1
    return (freq.get(b) ?? 0) - (freq.get(a) ?? 0)
  })
  return keys.slice(0, maxCols)
}

function isObjectRowArray(value: unknown): value is Array<Record<string, unknown>> {
  if (!Array.isArray(value) || value.length === 0) return false
  const sample = value.slice(0, 10)
  return sample.every((item) => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
}

function looksLikeUnifiedDiff(text: string): boolean {
  return /(^|\n)(diff --git |--- [^\n]+\n\+\+\+ [^\n]+|@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/.test(text)
}

export function extractOutputArtifacts(result: ToolCallResponse['result'], apiBase: string): OutputArtifact[] {
  const artifacts: OutputArtifact[] = []
  const seenImagePaths = new Set<string>()
  const seenImageDataSrc = new Set<string>()
  const seenPdfs = new Set<string>()
  let rootMcpImage: ImageArtifact | null = null

  const pushImage = (img: Omit<ImageArtifact, 'kind'>, options?: { isMcpBlock?: boolean; isRootPath?: boolean }) => {
    if (img.filePath) {
      if (seenImagePaths.has(img.filePath)) return
      // 当根结果同时包含 MCP inline image 与落盘 outputPath 时，复用已有的 inline 图并补全文件名，避免重复渲染
      if (options?.isRootPath && rootMcpImage && !rootMcpImage.filePath) {
        seenImagePaths.add(img.filePath)
        rootMcpImage.filePath = img.filePath
        rootMcpImage.downloadName = img.downloadName
        rootMcpImage.alt = img.alt
        return
      }
      seenImagePaths.add(img.filePath)
    } else {
      if (seenImageDataSrc.has(img.src)) return
      seenImageDataSrc.add(img.src)
    }
    const created: ImageArtifact = { kind: 'image', ...img }
    if (options?.isMcpBlock && !rootMcpImage) {
      rootMcpImage = created
    }
    artifacts.push(created)
  }

  const pushPdf = (filePath: string, id: string) => {
    if (seenPdfs.has(filePath)) return
    seenPdfs.add(filePath)
    artifacts.push({
      kind: 'pdf',
      id,
      src: buildMediaUrl(apiBase, filePath, false),
      downloadUrl: buildMediaUrl(apiBase, filePath, true),
      downloadName: baseNameOf(filePath),
      filePath
    })
  }

  const scanRecordForMedia = (rec: Record<string, unknown>, idPrefix: string, isRoot = false) => {
    const itemStem =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim().replace(/[^a-zA-Z0-9._-]+/g, '_')
        : typeof rec.format === 'string' && rec.format.trim()
          ? rec.format.trim()
          : 'preview'

    if (typeof rec.dataUri === 'string' && rec.dataUri.startsWith('data:image/')) {
      const ext = extFromDataUri(rec.dataUri)
      pushImage({
        id: `${idPrefix}-data-uri`,
        src: rec.dataUri,
        downloadUrl: rec.dataUri,
        downloadName: `${itemStem}.${ext}`,
        alt: `${itemStem}.${ext}`
      })
    } else if (
      typeof rec.base64 === 'string' &&
      typeof rec.mimeType === 'string' &&
      rec.mimeType.startsWith('image/')
    ) {
      const ext = extFromImageMime(rec.mimeType)
      const src = `data:${rec.mimeType};base64,${rec.base64}`
      pushImage({
        id: `${idPrefix}-base64`,
        src,
        downloadUrl: src,
        downloadName: `${itemStem}.${ext}`,
        alt: `${itemStem}.${ext}`
      })
    }

    for (const key of MEDIA_PATH_KEYS) {
      const val = rec[key]
      if (typeof val !== 'string' || !val.trim()) continue
      const p = val.trim()
      if (IMAGE_EXT_RE.test(p)) {
        pushImage(
          {
            id: `${idPrefix}-img-${key}`,
            src: buildMediaUrl(apiBase, p, false),
            downloadUrl: buildMediaUrl(apiBase, p, true),
            downloadName: baseNameOf(p),
            alt: baseNameOf(p),
            filePath: p
          },
          { isRootPath: isRoot && key === 'outputPath' }
        )
      } else if (PDF_EXT_RE.test(p)) {
        pushPdf(p, `${idPrefix}-pdf-${key}`)
      }
    }
  }

  // 1. 音频（含 MCP audio block、单条/批量/合并/SRT 拆分）
  for (const item of extractAudioItems(result, apiBase)) {
    artifacts.push({ kind: 'audio', id: `audio:${item.id}`, item })
  }

  // 2. MCP image block
  const contents = result.content ?? []
  contents.forEach((block, idx) => {
    if (block.type === 'image' && block.data) {
      const mime = block.mimeType || 'image/png'
      const ext = extFromImageMime(mime)
      const src = `data:${mime};base64,${block.data}`
      pushImage(
        {
          id: `mcp-img-${idx}`,
          src,
          downloadUrl: src,
          downloadName: `image-${idx + 1}.${ext}`,
          alt: `tool image ${idx + 1}`
        },
        { isMcpBlock: true }
      )
    }
  })

  // 3. 字幕（SRT / VTT）
  for (const sub of extractSubtitleItems(result)) {
    artifacts.push({ kind: 'subtitle', id: `sub:${sub.id}`, item: sub })
  }

  const { text, data } = extractCallPayload(result)

  // 4. 结构化数据中的单条/批量图片、PDF、终端字符画、Diff 与同构对象数组表格
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const record = data as Record<string, unknown>
    scanRecordForMedia(record, 'root', true)

    if (typeof record.terminal === 'string' && record.terminal.trim().length > 0) {
      artifacts.push({
        kind: 'terminal',
        id: 'terminal-root',
        title: typeof record.format === 'string' ? `${record.format} (terminal)` : 'terminal',
        content: record.terminal
      })
    }

    for (const arrKey of BATCH_ARRAY_KEYS) {
      const list = record[arrKey]
      if (!Array.isArray(list)) continue
      list.forEach((entry, idx) => {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          scanRecordForMedia(entry as Record<string, unknown>, `${arrKey}-${idx}`)
        }
      })
    }

    for (const key of ['diff', 'patch']) {
      const val = record[key]
      if (typeof val === 'string' && val.trim() && looksLikeUnifiedDiff(val)) {
        artifacts.push({
          kind: 'diff',
          id: `diff-${key}`,
          title: key,
          content: val
        })
      }
    }

    for (const [key, val] of Object.entries(record)) {
      if (!isObjectRowArray(val)) continue
      const columns = pickTableColumns(val)
      if (columns.length === 0) continue
      artifacts.push({
        kind: 'table',
        id: `table-${key}`,
        title: key,
        columns,
        rows: val,
        totalCount: val.length
      })
    }
  } else if (isObjectRowArray(data)) {
    const columns = pickTableColumns(data)
    if (columns.length > 0) {
      artifacts.push({
        kind: 'table',
        id: 'table-root',
        title: 'items',
        columns,
        rows: data,
        totalCount: data.length
      })
    }
  } else if (text && looksLikeUnifiedDiff(text)) {
    artifacts.push({
      kind: 'diff',
      id: 'diff-text',
      title: 'diff',
      content: text
    })
  }

  return artifacts
}

/**
 * 提取返回对象顶层的简短标量摘要（用于 Preview 页 KPI 摘要条）。
 */
export function extractResultSummary(result: ToolCallResponse['result'], maxItems = 10): SummaryEntry[] {
  const { data } = extractCallPayload(result)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return []
  const out: SummaryEntry[] = []
  for (const [key, val] of Object.entries(data as Record<string, unknown>)) {
    if (out.length >= maxItems) break
    if (val === undefined || val === null) continue
    if (SUMMARY_SKIP_KEY_RE.test(key) || /base64/i.test(key)) continue
    if (typeof val === 'number' || typeof val === 'boolean') {
      out.push({ key, value: String(val) })
    } else if (typeof val === 'string') {
      const trimmed = val.trim()
      if (!trimmed || trimmed.length > 120 || trimmed.includes('\n')) continue
      out.push({ key, value: trimmed })
    }
  }
  return out
}

export function hasRichArtifacts(artifacts: readonly OutputArtifact[]): boolean {
  return artifacts.length > 0
}
