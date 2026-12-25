import { describe, expect, it } from 'vitest'
import { extractOutputArtifacts, extractResultSummary, hasRichArtifacts } from '../src/lib/tool-debug/output-pipeline'
import {
  buildArgsFromState,
  createExampleFieldState,
  createInitialFieldState,
  formatBytes,
  formatDurationMs,
  hydrateStateFromArgs,
  parseInputSchema,
  redactLongBase64
} from '../src/lib/tool-debug/schema-parser'

const errors = {
  required: (name: string) => `required:${name}`,
  number: (name: string) => `number:${name}`,
  validJson: (name: string) => `json:${name}`
}

describe('tool-debug schema-parser', () => {
  const complexSchema = {
    type: 'object',
    required: ['text', 'items'],
    properties: {
      text: { type: 'string', description: 'Text to synthesize' },
      format: { type: 'string', enum: ['mp3', 'wav'] },
      rate: { anyOf: [{ type: 'string' }, { type: 'number' }], description: 'Speech rate' },
      concurrency: { type: 'integer', minimum: 1, maximum: 8 },
      verbose: { type: 'boolean', default: false },
      voiceMap: { type: 'object', additionalProperties: { type: 'string' } },
      tags: { type: 'array', items: { type: 'string' } },
      items: {
        type: 'array',
        items: {
          type: 'object',
          required: ['text'],
          properties: {
            text: { type: 'string' },
            voice: { type: 'string' },
            rate: { anyOf: [{ type: 'string' }, { type: 'number' }] }
          }
        }
      },
      imageBase64: { type: 'string', description: 'Image base64 payload' },
      srtContent: { type: 'string', description: 'SRT subtitle content' },
      outputDir: { type: 'string', description: 'Output directory' },
      outputPath: { type: 'string', description: 'File path' },
      extra: { type: 'object' }
    }
  }

  it('resolves all schema-driven widget types accurately', () => {
    const fields = parseInputSchema(complexSchema)
    const byName = Object.fromEntries(fields.map((f) => [f.name, f]))

    expect(byName.text?.widget).toBe('textarea')
    expect(byName.text?.required).toBe(true)
    expect(byName.format?.widget).toBe('enum')
    expect(byName.format?.options).toEqual(['mp3', 'wav'])
    expect(byName.rate?.widget).toBe('union')
    expect(byName.rate?.unionTypes).toEqual(['string', 'number'])
    expect(byName.concurrency?.widget).toBe('number')
    expect(byName.concurrency?.min).toBe(1)
    expect(byName.concurrency?.max).toBe(8)
    expect(byName.verbose?.widget).toBe('boolean')
    expect(byName.voiceMap?.widget).toBe('key_value')
    expect(byName.tags?.widget).toBe('string_array')
    expect(byName.items?.widget).toBe('object_array')
    expect(byName.items?.itemFields?.map((f) => f.name)).toEqual(['text', 'voice', 'rate'])
    expect(byName.imageBase64?.widget).toBe('base64')
    expect(byName.imageBase64?.accept).toBe('image/*')
    expect(byName.srtContent?.widget).toBe('srt')
    expect(byName.outputDir?.widget).toBe('path_dir')
    expect(byName.outputPath?.widget).toBe('path_file')
    expect(byName.extra?.widget).toBe('json')
  })

  it('unwraps nullable anyOf/oneOf and type arrays cleanly', () => {
    const fields = parseInputSchema({
      type: 'object',
      properties: {
        limit: { anyOf: [{ type: 'number', minimum: 1 }, { type: 'null' }], description: 'Max count' },
        mode: { oneOf: [{ type: 'string', enum: ['fast', 'accurate'] }, { type: 'null' }] },
        retries: { type: ['integer', 'null'], maximum: 5 }
      }
    })
    const byName = Object.fromEntries(fields.map((f) => [f.name, f]))

    expect(byName.limit?.widget).toBe('number')
    expect(byName.limit?.min).toBe(1)
    expect(byName.limit?.description).toBe('Max count')
    expect(byName.mode?.widget).toBe('enum')
    expect(byName.mode?.options).toEqual(['fast', 'accurate'])
    expect(byName.retries?.widget).toBe('number')
    expect(byName.retries?.max).toBe(5)
  })

  it('roundtrips Form <-> JSON state losslessly including union, key_value, string_array, and object_array', () => {
    const fields = parseInputSchema(complexSchema)
    const originalArgs = {
      text: 'Hello world',
      format: 'mp3',
      rate: 1.25,
      concurrency: 3,
      verbose: true,
      voiceMap: { Alice: 'zh-CN-XiaoxiaoNeural', Bob: 'en-US-GuyNeural' },
      tags: ['demo', 'tts'],
      items: [
        { text: 'Line 1', voice: 'zh-CN-XiaoxiaoNeural', rate: '+10%' },
        { text: 'Line 2', rate: 0.9 }
      ],
      extra: { nested: true }
    }

    const hydrated = hydrateStateFromArgs(fields, originalArgs)
    const built = buildArgsFromState(fields, hydrated, errors)

    expect(built.error).toBe('')
    expect(built.fieldErrors).toEqual({})
    expect(built.args).toEqual(originalArgs)
  })

  it('collects field-level errors for required fields and nested object_array items', () => {
    const fields = parseInputSchema(complexSchema)
    const state = createInitialFieldState(fields)

    const first = buildArgsFromState(fields, state, errors)
    expect(first.error).toBe('required:text')
    expect(first.fieldErrors).toEqual({ text: 'required:text', items: 'required:items' })

    state.text = 'ok'
    state.items = [{ text: '', voice: 'zh-CN-XiaoxiaoNeural' }]
    const nested = buildArgsFromState(fields, state, errors)
    expect(nested.fieldErrors['items[0].text']).toBe('required:text')
    expect(nested.fieldErrors.items).toBe('items[0]: required:text')
  })

  it('generates valid runnable example state from schema', () => {
    const fields = parseInputSchema(complexSchema)
    const exampleState = createExampleFieldState(fields)
    const built = buildArgsFromState(fields, exampleState, errors)

    expect(built.error).toBe('')
    expect(built.args?.text).toBe('Hello world')
    expect(Array.isArray(built.args?.items)).toBe(true)
    expect((built.args?.items as Array<Record<string, unknown>>)[0]?.text).toBe('Hello world')
  })

  it('redacts long base64 payloads and formats bytes/duration', () => {
    const big = 'A'.repeat(600)
    const redacted = redactLongBase64({ ok: true, audioBase64: big, nested: [`data:image/png;base64,${big}`] }) as {
      ok: boolean
      audioBase64: string
      nested: string[]
    }
    expect(redacted.ok).toBe(true)
    expect(redacted.audioBase64).toMatch(/^<base64: \d+ B>$/)
    expect(redacted.nested[0]).toMatch(/^<base64: \d+ B>$/)
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatDurationMs(65_000)).toBe('1m05s')
  })
})

describe('tool-debug output-pipeline', () => {
  it('extracts audio, batch image/pdf, subtitle, table, diff, and scalar summary cleanly', () => {
    const result = {
      content: [
        {
          type: 'image',
          mimeType: 'image/png',
          data: 'iVBORw0KGgo='
        },
        {
          type: 'text',
          text: JSON.stringify({
            total: 2,
            succeeded: 2,
            voice: 'zh-CN-XiaoxiaoNeural',
            audioPath: '/tmp/voice.mp3',
            outputPath: '/tmp/report.pdf',
            imagePath: '/tmp/chart.png',
            files: [{ path: '/tmp/page2.pdf' }, { imagePath: '/tmp/thumb.webp' }],
            srt: '1\n00:00:00,000 --> 00:00:01,500\nHello',
            diff: '--- a/file.ts\n+++ b/file.ts\n@@ -1,1 +1,1 @@\n-old\n+new',
            voices: [
              { shortName: 'zh-CN-XiaoxiaoNeural', locale: 'zh-CN', gender: 'Female', audioBase64: 'AAA' },
              { shortName: 'en-US-AriaNeural', locale: 'en-US', gender: 'Female' }
            ]
          })
        }
      ]
    }

    const artifacts = extractOutputArtifacts(result, '')
    expect(hasRichArtifacts(artifacts)).toBe(true)

    const kinds = artifacts.map((a) => a.kind)
    expect(kinds).toContain('audio')
    expect(kinds).toContain('image')
    expect(kinds).toContain('pdf')
    expect(kinds).toContain('subtitle')
    expect(kinds).toContain('diff')
    expect(kinds).toContain('table')

    const pdfs = artifacts.filter((a) => a.kind === 'pdf')
    expect(pdfs).toHaveLength(2)
    expect(pdfs[0]?.src).toBe('/api/tools/media?path=%2Ftmp%2Freport.pdf')
    expect(pdfs[1]?.src).toBe('/api/tools/media?path=%2Ftmp%2Fpage2.pdf')

    const images = artifacts.filter((a) => a.kind === 'image')
    expect(images).toHaveLength(3)

    const table = artifacts.find((a) => a.kind === 'table' && a.title === 'voices')
    expect(table?.kind === 'table' && table.columns).toEqual(['shortName', 'locale', 'gender'])
    expect(table?.kind === 'table' && table.rows).toHaveLength(2)

    const summary = extractResultSummary(result)
    expect(summary.map((s) => s.key)).toContain('total')
    expect(summary.map((s) => s.key)).toContain('voice')
    expect(summary.map((s) => s.key)).not.toContain('srt')
    expect(summary.map((s) => s.key)).not.toContain('diff')
  })

  it('deduplicates MCP image + dataUri + outputPath, preserves SVG extension, filters table dataUri, and extracts terminal art', () => {
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'
    const qrResult = {
      content: [
        { type: 'image', mimeType: 'image/png', data: pngBase64 },
        {
          type: 'text',
          text: JSON.stringify({
            format: 'qrcode',
            outputPath: '/tmp/hello.png',
            dataUri: `data:image/png;base64,${pngBase64}`
          })
        }
      ]
    }
    const qrArtifacts = extractOutputArtifacts(qrResult, '')
    const qrImages = qrArtifacts.filter((a) => a.kind === 'image')
    expect(qrImages).toHaveLength(1)
    expect(qrImages[0]?.kind === 'image' && qrImages[0].downloadName).toBe('hello.png')

    const svgAndBatchResult = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            format: 'qrcode',
            terminal: '████\n█  █\n████',
            dataUri: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
            items: [{ id: 'sku-1', format: 'code128', ok: true, dataUri: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' }]
          })
        }
      ]
    }
    const batchArtifacts = extractOutputArtifacts(svgAndBatchResult, '')
    const imgs = batchArtifacts.filter((a) => a.kind === 'image')
    expect(imgs).toHaveLength(1)
    expect(imgs[0]?.kind === 'image' && imgs[0].downloadName).toBe('qrcode.svg')

    const terms = batchArtifacts.filter((a) => a.kind === 'terminal')
    expect(terms).toHaveLength(1)

    const tbl = batchArtifacts.find((a) => a.kind === 'table')
    expect(tbl?.kind === 'table' && tbl.columns).not.toContain('dataUri')
  })
})
