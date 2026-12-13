import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { shRun, shellToolMap, shellToolsSchema, type ShellContext } from '../src/index.js'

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
    expect(shellToolsSchema.map((s) => s.name)).toEqual(['sh_run', 'sh_job_list', 'sh_job_output'])
    expect(Object.keys(shellToolMap)).toEqual(['sh_run', 'sh_job_list', 'sh_job_output'])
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
})
