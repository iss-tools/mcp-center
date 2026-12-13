const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|authorization|cookie|credential|bearer|(?<![a-z])token(?![a-z])|Token)/i

const DEFAULT_MAX_DEPTH = 5
const DEFAULT_MAX_KEYS = 40
const DEFAULT_MAX_ARRAY_ITEMS = 20
const DEFAULT_MAX_STRING_CHARS = 1000
const DEFAULT_MAX_TOTAL_CHARS = 4000

export interface SanitizeOptions {
  maxDepth?: number
  maxKeys?: number
  maxArrayItems?: number
  maxStringChars?: number
  maxTotalChars?: number
}

function truncateString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return `${value.slice(0, maxChars)}… [truncated, ${value.length} chars]`
}

function sanitizeValue(value: unknown, depth: number, opts: Required<SanitizeOptions>, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'boolean' || typeof value === 'number') return value
  if (typeof value === 'string') return truncateString(value, opts.maxStringChars)
  if (typeof value === 'bigint') return value.toString()
  if (typeof value !== 'object') return String(value)

  if (seen.has(value)) return '[Circular]'
  if (depth >= opts.maxDepth) return Array.isArray(value) ? `[Array(${value.length})]` : '[Object]'

  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const items = value.slice(0, opts.maxArrayItems).map((item) => sanitizeValue(item, depth + 1, opts, seen))
      if (value.length > opts.maxArrayItems) {
        items.push(`… [+${value.length - opts.maxArrayItems} items]`)
      }
      return items
    }

    const entries = Object.entries(value as Record<string, unknown>)
    const out: Record<string, unknown> = {}
    const limit = Math.min(entries.length, opts.maxKeys)
    for (let i = 0; i < limit; i += 1) {
      const [key, item] = entries[i]
      if (
        SENSITIVE_KEY_PATTERN.test(key) &&
        item !== null &&
        item !== undefined &&
        (typeof item !== 'object' || Array.isArray(item))
      ) {
        out[key] = '[REDACTED]'
      } else {
        out[key] = sanitizeValue(item, depth + 1, opts, seen)
      }
    }
    if (entries.length > opts.maxKeys) {
      out._omittedKeys = entries.length - opts.maxKeys
    }
    return out
  } finally {
    seen.delete(value)
  }
}

/**
 * 清洗并截断工具入参，用于审批展示与审计日志落盘：
 * - 自动脱敏 token / password / secret / apiKey 等敏感字段；
 * - 限制嵌套深度、字段数与单字段长度，避免大文件内容撑爆弹窗或日志。
 */
export function sanitizeArguments(args: unknown, options?: SanitizeOptions): Record<string, unknown> | undefined {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return undefined
  const record = args as Record<string, unknown>
  if (Object.keys(record).length === 0) return undefined

  const opts: Required<SanitizeOptions> = {
    maxDepth: options?.maxDepth ?? DEFAULT_MAX_DEPTH,
    maxKeys: options?.maxKeys ?? DEFAULT_MAX_KEYS,
    maxArrayItems: options?.maxArrayItems ?? DEFAULT_MAX_ARRAY_ITEMS,
    maxStringChars: options?.maxStringChars ?? DEFAULT_MAX_STRING_CHARS,
    maxTotalChars: options?.maxTotalChars ?? DEFAULT_MAX_TOTAL_CHARS
  }

  const sanitized = sanitizeValue(record, 0, opts, new WeakSet()) as Record<string, unknown>
  const serialized = JSON.stringify(sanitized)
  if (serialized.length <= opts.maxTotalChars) return sanitized

  // 整体仍超限时，收紧单字段长度再试一次；若依然超限则退回单字段截断预览。
  const tighter = sanitizeValue(
    record,
    0,
    { ...opts, maxStringChars: Math.min(opts.maxStringChars, 200), maxArrayItems: Math.min(opts.maxArrayItems, 8) },
    new WeakSet()
  ) as Record<string, unknown>
  const tighterSerialized = JSON.stringify(tighter)
  if (tighterSerialized.length <= opts.maxTotalChars) return tighter

  return {
    _truncated: true,
    preview: truncateString(tighterSerialized, opts.maxTotalChars)
  }
}

interface ToolContentBlock {
  type?: string
  text?: string
  data?: string
  mimeType?: string
  resource?: { uri?: string; text?: string; mimeType?: string }
}

/**
 * 将 MCP `CallToolResult` 提炼为可展示、可落盘的纯文本摘要，并限制最大长度。
 */
export function summarizeToolResult(result: unknown, maxChars = DEFAULT_MAX_TOTAL_CHARS): string | undefined {
  if (result === null || result === undefined) return undefined
  if (typeof result === 'string') {
    const trimmed = result.trim()
    return trimmed ? truncateString(trimmed, maxChars) : undefined
  }
  if (typeof result !== 'object') return truncateString(String(result), maxChars)

  const record = result as {
    content?: ToolContentBlock[]
    structuredContent?: unknown
  }

  const parts: string[] = []
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      if (!block || typeof block !== 'object') continue
      if (block.type === 'text' && typeof block.text === 'string') {
        if (block.text.length > 0) parts.push(block.text)
      } else if (block.type === 'image') {
        const size = typeof block.data === 'string' ? `${block.data.length} b64 chars` : 'empty'
        parts.push(`[image ${block.mimeType ?? 'binary'} (${size})]`)
      } else if (block.type === 'audio') {
        const size = typeof block.data === 'string' ? `${block.data.length} b64 chars` : 'empty'
        parts.push(`[audio ${block.mimeType ?? 'binary'} (${size})]`)
      } else if (block.type === 'resource') {
        const uri = block.resource?.uri ?? ''
        const text = block.resource?.text
        parts.push(text ? `[resource ${uri}]\n${text}` : `[resource ${uri || 'unknown'}]`)
      } else {
        try {
          parts.push(JSON.stringify(block))
        } catch {
          parts.push('[unserializable block]')
        }
      }
    }
  }

  if (record.structuredContent !== undefined) {
    const cleaned = sanitizeValue(
      record.structuredContent,
      0,
      {
        maxDepth: DEFAULT_MAX_DEPTH,
        maxKeys: DEFAULT_MAX_KEYS,
        maxArrayItems: DEFAULT_MAX_ARRAY_ITEMS,
        maxStringChars: DEFAULT_MAX_STRING_CHARS,
        maxTotalChars: maxChars
      },
      new WeakSet()
    )
    try {
      const json = JSON.stringify(cleaned, null, 2)
      if (json) parts.push(json)
    } catch {
      // ignore
    }
  }

  if (parts.length === 0) {
    try {
      const fallback = JSON.stringify(result)
      if (!fallback || fallback === '{}') return undefined
      return truncateString(fallback, maxChars)
    } catch {
      return undefined
    }
  }

  const combined = parts.join('\n').trim()
  if (!combined) return undefined
  return truncateString(combined, maxChars)
}
