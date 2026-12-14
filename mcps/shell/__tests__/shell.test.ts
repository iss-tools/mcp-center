import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  shJobKill,
  shJobWait,
  shRun,
  shWhich,
  shellToolMap,
  shellToolsSchema,
  type ShellContext
} from '../src/index.js'

let tmp: string

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-shell-')))
})

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

function createCtx(): ShellContext {
  return {
    workspace: tmp,
    timeoutMs: 5000,
    maxOutputChars: 4000,
    jobs: new Map()
  }
}

describe('shell 工具集纯函数与 schema', () => {
  it('导出完整 tools schema 与 tool map', () => {
    const expected = ['sh_which', 'sh_run', 'sh_job_list', 'sh_job_output', 'sh_job_wait', 'sh_job_kill']
    expect(shellToolsSchema.map((s) => s.name)).toEqual(expected)
    expect(Object.keys(shellToolMap)).toEqual(expected)
  })

  it('shWhich 正确查找存在的命令与不存在的命令', async () => {
    const nodeRes = await shWhich({ command: 'node' })
    expect(nodeRes.found).toBe(true)
    expect(nodeRes.path).toBeTruthy()

    const nopeRes = await shWhich({ command: 'definitely-not-a-real-cmd-xyz-999' })
    expect(nopeRes.found).toBe(false)
    expect(nopeRes.path).toBeUndefined()
  })

  it('shRun 正常执行命令并返回输出', async () => {
    const out = await shRun({ command: 'echo hello-shell' }, createCtx())
    expect(typeof out === 'string' ? out : '').toContain('hello-shell')
  })

  it('shRun 在执行目录不存在时给出明确提示而不是 spawn ENOENT', async () => {
    const missing = path.join(tmp, 'does-not-exist')
    await expect(shRun({ command: 'echo hi', cwd: missing }, createCtx())).rejects.toThrow(`执行目录不存在：${missing}`)
  })

  it('shRun 在执行目录是文件时给出明确提示', async () => {
    const filePath = path.join(tmp, 'sample.txt')
    fs.writeFileSync(filePath, 'ok', 'utf8')
    await expect(shRun({ command: 'echo hi', cwd: filePath }, createCtx())).rejects.toThrow('执行目录不是文件夹')
  })

  it('shJobWait 等待后台任务完成并支持超时返回', async () => {
    const ctx = createCtx()
    const started = await shRun({ command: 'echo bg-done', background: true }, ctx)
    expect(typeof started).toBe('object')
    const jobId = (started as { id: string }).id

    const waited = await shJobWait({ jobId, timeoutMs: 5000 }, ctx)
    expect(waited.timedOut).toBe(false)
    expect(waited.status).toBe('done')
    expect(waited.output).toContain('bg-done')
  })

  it('shJobKill 处理不存在任务与已结束任务', async () => {
    const ctx = createCtx()
    await expect(shJobKill({ jobId: 'missing-job' }, ctx)).rejects.toThrow('后台任务不存在')

    ctx.jobs.set('done-job', {
      id: 'done-job',
      command: 'echo done',
      cwd: tmp,
      startedAt: new Date().toISOString(),
      status: 'done',
      exitCode: 0,
      output: 'done'
    })
    const res = await shJobKill({ jobId: 'done-job' }, ctx)
    expect(res.killed).toBe(false)
    expect(res.message).toContain('无需终止')
  })
})
