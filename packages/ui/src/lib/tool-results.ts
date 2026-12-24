import type { ToolCallResponse } from '@/types'

export interface ToolResultRecord {
  id: number
  at: string
  target: string
  tool: string
  args: string
  ok: boolean
  durationMs: number
  text: string
  data: unknown
  rawResult: ToolCallResponse['result']
}

export interface CopyableField {
  path: string
  copyValue: string
  preview: string
  kind: 'string' | 'number' | 'boolean' | 'array' | 'object' | 'null'
}

export function extractCallPayload(result: ToolCallResponse['result']): { text: string; data: unknown } {
  const contents = result.content ?? []
  const text = contents
    .filter((item) => item.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text ?? '')
    .join('\n')

  if (result.structuredContent !== undefined) {
    return { text, data: result.structuredContent }
  }

  const trimmed = text.trim()
  if (trimmed) {
    try {
      return { text, data: JSON.parse(trimmed) }
    } catch {
      // Plain text response; leave data undefined.
    }
  }
  return { text, data: undefined }
}

function kindOf(value: unknown): CopyableField['kind'] {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'object') return 'object'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'boolean') return 'boolean'
  return 'string'
}

function toCopyValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

export function formatValuePreview(value: unknown, maxLen = 72): string {
  let raw: string
  if (typeof value === 'string') {
    raw = value
  } else if (value === null || value === undefined || typeof value === 'number' || typeof value === 'boolean') {
    raw = String(value)
  } else if (Array.isArray(value)) {
    raw = `[${value.length} items]`
  } else {
    const keys = Object.keys(value as Record<string, unknown>)
    raw = `{${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''}}`
  }
  const singleLine = raw.replace(/\s+/g, ' ').trim()
  return singleLine.length > maxLen ? `${singleLine.slice(0, maxLen - 1)}…` : singleLine
}

const SIMPLE_IDENT = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/

function joinPath(base: string, key: string): string {
  if (!base) return SIMPLE_IDENT.test(key) ? key : `[${JSON.stringify(key)}]`
  return SIMPLE_IDENT.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`
}

export function extractCopyableFields(
  record: ToolResultRecord,
  options?: { maxDepth?: number; maxItems?: number; maxArraySample?: number }
): CopyableField[] {
  const maxDepth = options?.maxDepth ?? 4
  const maxItems = options?.maxItems ?? 60
  const maxArraySample = options?.maxArraySample ?? 5
  const fields: CopyableField[] = []

  const push = (path: string, value: unknown) => {
    if (fields.length >= maxItems) return
    fields.push({
      path,
      copyValue: toCopyValue(value),
      preview: formatValuePreview(value),
      kind: kindOf(value)
    })
  }

  const walk = (value: unknown, path: string, depth: number) => {
    if (fields.length >= maxItems || depth > maxDepth || value === undefined) return
    if (value === null || typeof value !== 'object') {
      if (path) push(path, value)
      return
    }
    if (Array.isArray(value)) {
      const count = Math.min(value.length, maxArraySample)
      for (let idx = 0; idx < count; idx += 1) {
        walk(value[idx], `${path}[${idx}]`, depth + 1)
      }
      return
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (fields.length >= maxItems) break
      walk(child, joinPath(path, key), depth + 1)
    }
  }

  if (record.data !== undefined && record.data !== null && typeof record.data === 'object') {
    walk(record.data, '', 0)
  }

  return fields
}
