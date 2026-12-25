export type FieldWidgetType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'boolean'
  | 'enum'
  | 'union'
  | 'path_file'
  | 'path_dir'
  | 'base64'
  | 'srt'
  | 'key_value'
  | 'string_array'
  | 'object_array'
  | 'json'

export type FieldKind =
  'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'union' | 'array' | 'object' | 'record' | 'unknown'

export interface FieldDescriptor {
  name: string
  kind: FieldKind
  widget: FieldWidgetType
  required: boolean
  description: string
  defaultValue?: unknown
  options?: string[]
  unionTypes?: Array<'string' | 'number' | 'boolean'>
  min?: number
  max?: number
  accept?: string
  itemFields?: FieldDescriptor[]
  rawSchema: Record<string, unknown>
}

export interface KeyValueRow {
  key: string
  value: string
}

export interface Base64FieldMeta {
  fileName: string
  mimeType: string
  byteSize: number
  previewUrl?: string
  rawBase64: string
  dataUri: string
  asDataUri: boolean
  manualMode: boolean
}

export interface FieldWidgetMatcher {
  id: string
  priority: number
  match: (field: Omit<FieldDescriptor, 'widget'>) => { widget: FieldWidgetType; accept?: string } | null
}

/**
 * 可扩展的输入控件注册表：按 priority 降序匹配，优先遵循 JSON Schema 结构，
 * 字段名与描述启发式仅作为无结构化提示时的补充。
 */
export const DEFAULT_INPUT_MATCHERS: readonly FieldWidgetMatcher[] = [
  {
    id: 'enum',
    priority: 100,
    match: (f) => (f.kind === 'enum' && f.options && f.options.length > 0 ? { widget: 'enum' } : null)
  },
  {
    id: 'boolean',
    priority: 95,
    match: (f) => (f.kind === 'boolean' ? { widget: 'boolean' } : null)
  },
  {
    id: 'number',
    priority: 90,
    match: (f) => (f.kind === 'number' || f.kind === 'integer' ? { widget: 'number' } : null)
  },
  {
    id: 'union',
    priority: 85,
    match: (f) => (f.kind === 'union' && f.unionTypes && f.unionTypes.length >= 2 ? { widget: 'union' } : null)
  },
  {
    id: 'record-kv',
    priority: 80,
    match: (f) => (f.kind === 'record' ? { widget: 'key_value' } : null)
  },
  {
    id: 'object-array',
    priority: 78,
    match: (f) => (f.kind === 'array' && f.itemFields && f.itemFields.length > 0 ? { widget: 'object_array' } : null)
  },
  {
    id: 'string-array',
    priority: 75,
    match: (f) => {
      if (f.kind !== 'array') return null
      const items = f.rawSchema.items as Record<string, unknown> | undefined
      return items?.type === 'string' ? { widget: 'string_array' } : null
    }
  },
  {
    id: 'json-fallback',
    priority: 70,
    match: (f) => (f.kind === 'array' || f.kind === 'object' ? { widget: 'json' } : null)
  },
  {
    id: 'base64-upload',
    priority: 60,
    match: (f) => {
      if (f.kind !== 'string') return null
      if (!/base64|datauri|data_uri/i.test(f.name) && f.rawSchema.contentEncoding !== 'base64') return null
      const isPdf = /pdf/i.test(f.name) || /pdf/i.test(f.description)
      const isImage = /image|img|photo|picture|图片|截图|二维码|条码/i.test(`${f.name} ${f.description}`)
      return {
        widget: 'base64',
        accept: isPdf && !isImage ? '.pdf,application/pdf' : isImage ? 'image/*' : 'image/*,.pdf'
      }
    }
  },
  {
    id: 'srt-import',
    priority: 55,
    match: (f) => {
      if (f.kind !== 'string') return null
      if (/^srtcontent$/i.test(f.name) || (/(srt|vtt)/i.test(f.name) && /content|text/i.test(f.name))) {
        return { widget: 'srt', accept: '.srt,.vtt,text/plain' }
      }
      return null
    }
  },
  {
    id: 'path-dir',
    priority: 50,
    match: (f) => {
      if (f.kind !== 'string') return null
      if (
        /^(dir|outputdir|folder|directory|cwd|rootdir|workdir|workspace)$/i.test(f.name) ||
        (/(目录|folder|directory)/i.test(f.description) && !/(文件或目录|file or dir)/i.test(f.description))
      ) {
        return { widget: 'path_dir' }
      }
      return null
    }
  },
  {
    id: 'path-file',
    priority: 45,
    match: (f) => {
      if (f.kind !== 'string') return null
      if (
        /^(file|filepath|path|dest|source|src|target|image|imagepath|pdf|document|doc|srtpath|outputpath|subtitlepath|mergedoutputpath|mergedsubtitlepath|audiopath)$/i.test(
          f.name
        ) ||
        /(文件路径|保存路径|图片路径|源图片|源文档|字幕文件|PDF 文件|file path)/i.test(f.description)
      ) {
        return { widget: 'path_file' }
      }
      return null
    }
  },
  {
    id: 'textarea',
    priority: 30,
    match: (f) => {
      if (f.kind !== 'string') return null
      if (/^(text|content|body|script|prompt|markdown|html|code|patch|diff)$/i.test(f.name)) {
        return { widget: 'textarea' }
      }
      return null
    }
  }
]

export function resolveFieldWidget(
  field: Omit<FieldDescriptor, 'widget'>,
  matchers: readonly FieldWidgetMatcher[] = DEFAULT_INPUT_MATCHERS
): { widget: FieldWidgetType; accept?: string } {
  const ordered = [...matchers].sort((a, b) => b.priority - a.priority)
  for (const matcher of ordered) {
    const res = matcher.match(field)
    if (res) return res
  }
  return { widget: 'text' }
}

/**
 * 剥离 Zod `.nullable()` / OpenAPI / Pydantic 常见的 null 联合包装：
 * - `type: ['number', 'null']` -> `type: 'number'`
 * - `anyOf: [{ type: 'number', minimum: 1 }, { type: 'null' }]` -> 展开为非 null 分支
 */
function unwrapNullableSchema(prop: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(prop.type)) {
    const nonNullTypes = prop.type.filter((t) => t !== 'null')
    if (nonNullTypes.length === 1) {
      return { ...prop, type: nonNullTypes[0] }
    }
  }
  const unionKey = Array.isArray(prop.anyOf) ? 'anyOf' : Array.isArray(prop.oneOf) ? 'oneOf' : null
  if (unionKey) {
    const branches = (prop[unionKey] as unknown[]).filter(
      (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object'
    )
    const nonNullBranches = branches.filter((b) => b.type !== 'null')
    if (nonNullBranches.length === 1 && nonNullBranches.length < branches.length) {
      const inner = unwrapNullableSchema(nonNullBranches[0]!)
      const merged: Record<string, unknown> = { ...prop, ...inner }
      delete merged[unionKey]
      if (typeof prop.description === 'string' && !inner.description) merged.description = prop.description
      if (prop.default !== undefined && inner.default === undefined) merged.default = prop.default
      if (prop.examples !== undefined && inner.examples === undefined) merged.examples = prop.examples
      return merged
    }
  }
  return prop
}

function extractUnionPrimitives(prop: Record<string, unknown>): Array<'string' | 'number' | 'boolean'> | undefined {
  const variants = (Array.isArray(prop.anyOf) ? prop.anyOf : Array.isArray(prop.oneOf) ? prop.oneOf : null) as Array<
    Record<string, unknown>
  > | null
  if (!variants || variants.length < 2) return undefined
  const types: Array<'string' | 'number' | 'boolean'> = []
  for (const v of variants) {
    const t = v?.type
    if (t === 'string' && !types.includes('string')) types.push('string')
    else if ((t === 'number' || t === 'integer') && !types.includes('number')) types.push('number')
    else if (t === 'boolean' && !types.includes('boolean')) types.push('boolean')
  }
  return types.length >= 2 ? types : undefined
}

function parseSingleProperty(name: string, raw: unknown, required: boolean, depth: number): FieldDescriptor {
  const rawObj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const prop = unwrapNullableSchema(rawObj)
  const options = Array.isArray(prop.enum)
    ? prop.enum.filter((item) => item !== null && item !== undefined).map((item) => String(item))
    : undefined
  const unionTypes = !options || options.length === 0 ? extractUnionPrimitives(prop) : undefined

  let kind: FieldKind
  let itemFields: FieldDescriptor[] | undefined

  if (options && options.length > 0) {
    kind = 'enum'
  } else if (unionTypes) {
    kind = 'union'
  } else if (prop.type === 'boolean') {
    kind = 'boolean'
  } else if (prop.type === 'integer') {
    kind = 'integer'
  } else if (prop.type === 'number') {
    kind = 'number'
  } else if (prop.type === 'array') {
    kind = 'array'
    const itemSchema = prop.items as Record<string, unknown> | undefined
    if (depth < 2 && itemSchema && itemSchema.type === 'object' && itemSchema.properties) {
      itemFields = parseInputSchema(itemSchema, depth + 1)
    }
  } else if (prop.type === 'object') {
    const hasProps = prop.properties && typeof prop.properties === 'object' && Object.keys(prop.properties).length > 0
    const addl = prop.additionalProperties as Record<string, unknown> | boolean | undefined
    if (!hasProps && addl && typeof addl === 'object' && addl.type === 'string') {
      kind = 'record'
    } else {
      kind = 'object'
    }
  } else if (prop.type === 'string' || prop.type === undefined) {
    kind = 'string'
  } else {
    kind = 'unknown'
  }

  const base: Omit<FieldDescriptor, 'widget'> = {
    name,
    kind,
    required,
    description: typeof prop.description === 'string' ? prop.description : '',
    ...(prop.default !== undefined ? { defaultValue: prop.default } : {}),
    ...(options && options.length > 0 ? { options } : {}),
    ...(unionTypes ? { unionTypes } : {}),
    ...(typeof prop.minimum === 'number' ? { min: prop.minimum } : {}),
    ...(typeof prop.maximum === 'number' ? { max: prop.maximum } : {}),
    ...(itemFields ? { itemFields } : {}),
    rawSchema: prop
  }

  const resolved = resolveFieldWidget(base)
  return {
    ...base,
    widget: resolved.widget,
    ...(resolved.accept ? { accept: resolved.accept } : {})
  }
}

export function parseInputSchema(input: Record<string, unknown> | undefined, depth = 0): FieldDescriptor[] {
  const shape = (input ?? {}) as { properties?: Record<string, unknown>; required?: unknown }
  const required = new Set(Array.isArray(shape.required) ? shape.required.map(String) : [])
  if (!shape.properties || typeof shape.properties !== 'object') return []
  return Object.entries(shape.properties).map(([name, raw]) =>
    parseSingleProperty(name, raw, required.has(name), depth)
  )
}

export function createInitialFieldState(fields: readonly FieldDescriptor[]): Record<string, unknown> {
  const state: Record<string, unknown> = {}
  for (const field of fields) {
    if (field.widget === 'boolean') {
      if (field.required) {
        state[field.name] = typeof field.defaultValue === 'boolean' ? field.defaultValue : false
      } else {
        state[field.name] = typeof field.defaultValue === 'boolean' ? String(field.defaultValue) : ''
      }
    } else if (field.widget === 'key_value') {
      state[field.name] = [] as KeyValueRow[]
    } else if (field.widget === 'string_array') {
      state[field.name] = [] as string[]
    } else if (field.widget === 'object_array') {
      state[field.name] = [] as Array<Record<string, unknown>>
    } else {
      state[field.name] = ''
    }
  }
  return state
}

function pickSchemaExample(field: FieldDescriptor): unknown {
  const examples = field.rawSchema.examples
  if (Array.isArray(examples) && examples.length > 0 && examples[0] !== undefined) return examples[0]
  if (field.rawSchema.example !== undefined) return field.rawSchema.example
  if (field.defaultValue !== undefined) return field.defaultValue
  return undefined
}

/**
 * 基于 JSON Schema（examples / default / enum / required）生成一份可直接运行的示例表单状态。
 */
export function createExampleFieldState(fields: readonly FieldDescriptor[]): Record<string, unknown> {
  const state = createInitialFieldState(fields)
  for (const field of fields) {
    const explicit = pickSchemaExample(field)
    if (explicit !== undefined) {
      const hydrated = hydrateStateFromArgs([field], { [field.name]: explicit })
      state[field.name] = hydrated[field.name]
      continue
    }
    if (!field.required) continue

    if (field.widget === 'enum' && field.options && field.options.length > 0) {
      state[field.name] = field.options[0]
    } else if (field.widget === 'boolean') {
      state[field.name] = true
    } else if (field.widget === 'number') {
      state[field.name] = String(field.min ?? 1)
    } else if (field.widget === 'union') {
      state[field.name] = field.unionTypes?.includes('number') ? '1' : 'example'
    } else if (field.widget === 'key_value') {
      state[field.name] = [{ key: 'key', value: 'value' }] as KeyValueRow[]
    } else if (field.widget === 'string_array') {
      state[field.name] = ['example']
    } else if (field.widget === 'object_array' && field.itemFields) {
      state[field.name] = [createExampleFieldState(field.itemFields)]
    } else if (field.widget === 'srt') {
      state[field.name] = '1\n00:00:00,000 --> 00:00:02,000\nHello world'
    } else if (field.widget === 'json') {
      state[field.name] = field.kind === 'array' ? '[]' : '{}'
    } else if (field.widget === 'path_dir') {
      state[field.name] = '.'
    } else if (field.widget === 'path_file') {
      state[field.name] = 'example.txt'
    } else {
      state[field.name] = 'Hello world'
    }
  }
  return state
}

export function hydrateStateFromArgs(
  fields: readonly FieldDescriptor[],
  args: Record<string, unknown>
): Record<string, unknown> {
  const state = createInitialFieldState(fields)
  for (const field of fields) {
    const val = args[field.name]
    if (val === undefined || val === null) continue
    if (field.widget === 'boolean') {
      state[field.name] = field.required ? Boolean(val) : String(Boolean(val))
    } else if (field.widget === 'key_value' && typeof val === 'object' && !Array.isArray(val)) {
      state[field.name] = Object.entries(val as Record<string, unknown>).map(([k, v]) => ({
        key: k,
        value: String(v ?? '')
      }))
    } else if (field.widget === 'string_array' && Array.isArray(val)) {
      state[field.name] = val.map((item) => String(item ?? ''))
    } else if (field.widget === 'object_array' && Array.isArray(val) && field.itemFields) {
      state[field.name] = val
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .map((item) => hydrateStateFromArgs(field.itemFields!, item))
    } else if (field.widget === 'json') {
      state[field.name] = typeof val === 'string' ? val : JSON.stringify(val, null, 2)
    } else {
      state[field.name] = String(val)
    }
  }
  return state
}

export interface BuildArgsErrorMessages {
  required: (name: string) => string
  number: (name: string) => string
  validJson: (name: string) => string
}

export interface BuildArgsResult {
  args: Record<string, unknown> | null
  error: string
  fieldErrors: Record<string, string>
}

export function buildArgsFromState(
  fields: readonly FieldDescriptor[],
  state: Record<string, unknown>,
  errors: BuildArgsErrorMessages
): BuildArgsResult {
  const args: Record<string, unknown> = {}
  const fieldErrors: Record<string, string> = {}

  const recordError = (key: string, message: string) => {
    if (!fieldErrors[key]) fieldErrors[key] = message
  }

  for (const field of fields) {
    const rawVal = state[field.name]

    if (field.widget === 'boolean') {
      if (field.required) {
        args[field.name] = Boolean(rawVal)
      } else if (rawVal === 'true' || rawVal === 'false') {
        args[field.name] = rawVal === 'true'
      } else if (typeof rawVal === 'boolean') {
        args[field.name] = rawVal
      }
      continue
    }

    if (field.widget === 'key_value') {
      const rows = Array.isArray(rawVal) ? (rawVal as KeyValueRow[]) : []
      const map: Record<string, string> = {}
      for (const row of rows) {
        const k = String(row?.key ?? '').trim()
        if (k) map[k] = String(row?.value ?? '').trim()
      }
      if (Object.keys(map).length > 0) {
        args[field.name] = map
      } else if (field.required) {
        recordError(field.name, errors.required(field.name))
      }
      continue
    }

    if (field.widget === 'string_array') {
      const rows = (Array.isArray(rawVal) ? rawVal : []).map((s) => String(s ?? '').trim()).filter(Boolean)
      if (rows.length > 0) {
        args[field.name] = rows
      } else if (field.required) {
        recordError(field.name, errors.required(field.name))
      }
      continue
    }

    if (field.widget === 'object_array' && field.itemFields) {
      const rows = Array.isArray(rawVal) ? (rawVal as Array<Record<string, unknown>>) : []
      if (rows.length === 0) {
        if (field.required) recordError(field.name, errors.required(field.name))
        continue
      }
      const builtItems: Array<Record<string, unknown>> = []
      for (let i = 0; i < rows.length; i += 1) {
        const sub = buildArgsFromState(field.itemFields, rows[i] ?? {}, errors)
        if (!sub.args) {
          for (const [subKey, subErr] of Object.entries(sub.fieldErrors)) {
            recordError(`${field.name}[${i}].${subKey}`, subErr)
          }
          recordError(field.name, `${field.name}[${i}]: ${sub.error}`)
        } else {
          builtItems.push(sub.args)
        }
      }
      if (!fieldErrors[field.name]) {
        args[field.name] = builtItems
      }
      continue
    }

    const raw = String(rawVal ?? '').trim()
    if (!raw) {
      if (field.required) recordError(field.name, errors.required(field.name))
      continue
    }

    if (field.widget === 'number') {
      const num = Number(raw)
      if (!Number.isFinite(num)) {
        recordError(field.name, errors.number(field.name))
        continue
      }
      args[field.name] = num
      continue
    }

    if (field.widget === 'union') {
      if (field.unionTypes?.includes('number') && /^-?\d+(\.\d+)?$/.test(raw)) {
        args[field.name] = Number(raw)
      } else if (field.unionTypes?.includes('boolean') && (raw === 'true' || raw === 'false')) {
        args[field.name] = raw === 'true'
      } else {
        args[field.name] = raw
      }
      continue
    }

    if (field.widget === 'json') {
      try {
        args[field.name] = JSON.parse(raw)
      } catch {
        recordError(field.name, errors.validJson(field.name))
      }
      continue
    }

    args[field.name] = raw
  }

  const firstError = Object.values(fieldErrors)[0] ?? ''
  if (firstError) {
    return { args: null, error: firstError, fieldErrors }
  }
  return { args, error: '', fieldErrors }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatDurationMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return ''
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 2 : 1)}s`
  const min = Math.floor(sec / 60)
  const rem = Math.round(sec % 60)
  return `${min}m${String(rem).padStart(2, '0')}s`
}

export function redactLongBase64(value: unknown): unknown {
  if (typeof value === 'string') {
    if (value.length > 512 && (/^data:[^;]+;base64,/i.test(value) || /^[A-Za-z0-9+/=_-]{512,}$/.test(value))) {
      return `<base64: ${formatBytes(Math.floor((value.length * 3) / 4))}>`
    }
    return value
  }
  if (Array.isArray(value)) return value.map(redactLongBase64)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactLongBase64(v)
    }
    return out
  }
  return value
}
