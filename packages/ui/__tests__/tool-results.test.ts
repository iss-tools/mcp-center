import { describe, expect, it } from 'vitest'
import { extractCallPayload, extractCopyableFields, type ToolResultRecord } from '../src/lib/tool-results'

function makeRecord(id: number, text: string, structuredContent?: Record<string, unknown>): ToolResultRecord {
  const rawResult = {
    content: [{ type: 'text', text }],
    ...(structuredContent ? { structuredContent } : {})
  }
  const payload = extractCallPayload(rawResult)
  return {
    id,
    at: '12:00:00',
    target: 'files',
    tool: 'fs_list',
    args: '{}',
    ok: true,
    durationMs: 12,
    text: payload.text,
    data: payload.data,
    rawResult
  }
}

describe('tool-results 返回结果解析与速拷字段提取', () => {
  it('自动解析 JSON 文本并提取可一键复制的原始值', () => {
    const rec = makeRecord(1, JSON.stringify({ entries: [{ name: 'a.ts', path: 'src/a.ts' }], count: 1 }))
    const fields = extractCopyableFields(rec)
    expect(fields.find((f) => f.path === 'entries[0].path')?.copyValue).toBe('src/a.ts')
    expect(fields.find((f) => f.path === 'count')?.copyValue).toBe('1')
  })

  it('优先使用 structuredContent，纯文本返回不生成空字段列表', () => {
    const structured = makeRecord(2, 'ok', { jobId: 'job-99', active: true })
    const fields = extractCopyableFields(structured)
    expect(fields.find((f) => f.path === 'jobId')?.copyValue).toBe('job-99')
    expect(fields.find((f) => f.path === 'active')?.copyValue).toBe('true')

    const plain = makeRecord(3, 'hello world')
    expect(plain.data).toBeUndefined()
    expect(extractCopyableFields(plain)).toEqual([])
  })
})
