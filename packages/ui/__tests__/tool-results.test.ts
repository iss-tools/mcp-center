import { describe, expect, it } from 'vitest'
import {
  extractAudioItems,
  extractCallPayload,
  extractCopyableFields,
  extractSubtitleItems,
  type ToolResultRecord
} from '../src/lib/tool-results'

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

  it('提取单条、批量合并、base64 与 MCP audio 块的音频预览及字幕下载项', () => {
    const single = {
      content: [{ type: 'text', text: '{}' }],
      structuredContent: {
        ok: true,
        voice: 'zh-CN-XiaoxiaoNeural',
        audioPath: '/tmp/edge-tts-1.mp3',
        durationMs: 1850,
        bytes: 11200,
        srt: '1\n00:00:00,000 --> 00:00:01,850\n你好\n',
        subtitlePath: '/tmp/edge-tts-1.srt'
      }
    }
    const audios = extractAudioItems(single, 'http://localhost:8899')
    expect(audios).toHaveLength(1)
    expect(audios[0]?.src).toBe('http://localhost:8899/api/tools/media?path=%2Ftmp%2Fedge-tts-1.mp3')
    expect(audios[0]?.downloadUrl).toBe('http://localhost:8899/api/tools/media?path=%2Ftmp%2Fedge-tts-1.mp3&download=1')
    expect(audios[0]?.downloadName).toBe('edge-tts-1.mp3')

    const subs = extractSubtitleItems(single)
    expect(subs).toHaveLength(1)
    expect(subs[0]?.format).toBe('srt')
    expect(subs[0]?.downloadName).toBe('edge-tts-1.srt')

    const batch = {
      content: [{ type: 'audio', data: 'SUQz', mimeType: 'audio/mpeg' }],
      structuredContent: {
        ok: true,
        outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
        mergedAudioPath: '/tmp/batch/merged.mp3',
        totalDurationMs: 3200,
        mergedSrt: '1\n00:00:00,000 --> 00:00:03,200\n合并\n',
        items: [
          { id: 'a', ok: true, voice: 'zh-CN-YunxiNeural', audioPath: '/tmp/batch/01-a.mp3', durationMs: 1600 },
          { id: 'b', ok: false, audioPath: null }
        ]
      }
    }
    const batchAudios = extractAudioItems(batch, 'http://localhost:8899/')
    expect(batchAudios).toHaveLength(3)
    expect(batchAudios[0]?.src).toBe('data:audio/mpeg;base64,SUQz')
    expect(batchAudios[1]?.id).toBe('merged')
    expect(batchAudios[2]?.id).toBe('item-0')

    const batchSubs = extractSubtitleItems(batch)
    expect(batchSubs).toHaveLength(1)
    expect(batchSubs[0]?.id).toBe('mergedSrt')
  })
})
