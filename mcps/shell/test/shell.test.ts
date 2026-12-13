import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { McpDeps, ToolRegistrar } from '@iss-ai/mcp-center-mcp-kit'
import type { ShellJob } from '@iss-ai/mcp-center-shared'
import { registerShellTools } from '../src/shell.js'

type ToolHandler = (
  args: Record<string, unknown>
) => Promise<{ content: { type: string; text: string }[]; isError?: boolean }>

let tmp: string

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-shell-')))
})

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

function setup(authorizeImpl?: McpDeps['authorize']) {
  const handlers = new Map<string, ToolHandler>()
  const registrar: ToolRegistrar = {
    register(name, _description, _schema, _operation, handler) {
      handlers.set(name, handler as unknown as ToolHandler)
    }
  }
  const authorize = vi.fn(authorizeImpl ?? (async () => undefined))
  const jobs = new Map<string, ShellJob>()
  const deps: McpDeps = {
    serverId: 'shell',
    workspace: () => tmp,
    shellTimeoutMs: () => 5000,
    maxOutputChars: () => 4000,
    jobs,
    authorize,
    evaluate: async () => ({ decision: 'allow', reason: 'ok' }),
    pluginConfig: () => undefined,
    log: () => undefined,
    describe: () => ({})
  }
  registerShellTools(registrar, deps)
  return { handlers, authorize, jobs }
}

describe('shell 工具集', () => {
  it('sh_run 先调用 authorize 再执行命令', async () => {
    const { handlers, authorize } = setup()
    const result = await handlers.get('sh_run')!({ command: 'echo hello-shell' })
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'execute',
        command: 'echo hello-shell',
        tool: 'sh_run',
        serverId: 'shell'
      })
    )
    expect(result.isError).toBeFalsy()
    expect(result.content[0]?.text).toContain('hello-shell')
  })

  it('sh_job_output 带 kill=true 时必须经过 authorize 校验', async () => {
    const { handlers, authorize, jobs } = setup(async () => {
      throw new Error('策略拒绝：禁止终止')
    })
    jobs.set('job-1', {
      id: 'job-1',
      command: 'sleep 60',
      cwd: tmp,
      startedAt: new Date().toISOString(),
      status: 'running',
      pid: 999999,
      output: '',
      outputChars: 0,
      truncated: false
    })

    await expect(handlers.get('sh_job_output')!({ jobId: 'job-1', kill: true })).rejects.toThrow('策略拒绝')
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'execute',
        command: 'kill job-1',
        tool: 'sh_job_output',
        serverId: 'shell'
      })
    )
  })

  it('sh_run 在执行目录不存在时给出明确提示而不是 spawn ENOENT', async () => {
    const { handlers } = setup()
    const missing = path.join(tmp, 'does-not-exist')
    const result = await handlers.get('sh_run')!({ command: 'echo hi', cwd: missing })
    expect(result.isError).toBe(true)
    expect(result.content[0]?.text).toContain('执行目录不存在')
    expect(result.content[0]?.text).toContain(missing)
  })

  it('sh_run 在执行目录是文件时给出明确提示', async () => {
    const { handlers } = setup()
    const filePath = path.join(tmp, 'sample.txt')
    fs.writeFileSync(filePath, 'ok', 'utf8')
    const result = await handlers.get('sh_run')!({ command: 'echo hi', cwd: filePath })
    expect(result.isError).toBe(true)
    expect(result.content[0]?.text).toContain('执行目录不是文件夹')
  })
})
