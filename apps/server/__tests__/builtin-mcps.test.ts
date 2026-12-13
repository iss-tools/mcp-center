import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createBuiltinSources, type McpDeps } from '@iss-ai/mcp-center-core'
import { filesMcp, gitMcp, shellMcp } from '../src/builtin-mcps.js'

let tmp: string
let outside: string
let originalHome: string | undefined

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server-builtin-')))
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server-builtin-out-')))
  originalHome = process.env.MCP_CENTER_HOME
  process.env.MCP_CENTER_HOME = path.join(outside, 'home')
})

afterAll(() => {
  if (originalHome === undefined) delete process.env.MCP_CENTER_HOME
  else process.env.MCP_CENTER_HOME = originalHome
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
})

function buildToolHandlers(authorizeImpl?: McpDeps['authorize']) {
  const authorize = vi.fn(authorizeImpl ?? (async () => undefined))
  const jobs = new Map()
  const deps: McpDeps = {
    serverId: 'local',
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
  const sources = createBuiltinSources([filesMcp, gitMcp, shellMcp], deps)
  const tools = new Map(sources.flatMap((s) => s.provider.tools.map((t) => [t.name, t])))
  return { tools, authorize, jobs }
}

describe('内置 MCP 适配层授权与安全校验', () => {
  it('fs_delete 删除符号链接时只校验父目录授权，审批期间路径被替换时全部拒绝', async () => {
    const outTarget = path.join(outside, 'precious.txt')
    fs.writeFileSync(outTarget, 'keep-me')
    const link = path.join(tmp, 'link-to-outside')
    fs.symlinkSync(outTarget, link)

    const { tools, authorize } = buildToolHandlers()
    const delRes = await tools.get('fs_delete')!.handler({ path: 'link-to-outside' })
    expect(delRes.isError).toBeFalsy()
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'delete', targetPath: tmp, tool: 'fs_delete', serverId: 'files' })
    )
    expect(fs.existsSync(outTarget)).toBe(true)

    const outSecret = path.join(outside, 'secret.txt')
    fs.writeFileSync(outSecret, 'secret-data')
    for (const [toolName, extra] of [
      ['fs_read', {}],
      ['fs_write', { content: 'new' }],
      ['fs_edit', { oldText: 'safe', newText: 'changed' }],
      ['fs_delete', { permanent: true }]
    ] as const) {
      const rel = `toctou-${toolName}.txt`
      const full = path.join(tmp, rel)
      fs.writeFileSync(full, 'safe-content')
      const { tools: swappedTools } = buildToolHandlers(async () => {
        fs.unlinkSync(full)
        fs.symlinkSync(outSecret, full)
      })
      const res = await swappedTools.get(toolName)!.handler({ path: rel, ...extra })
      expect(res.isError).toBe(true)
      expect((res.content[0] as { text: string }).text).toContain('发生变化')
      fs.unlinkSync(full)
    }
    expect(fs.readFileSync(outSecret, 'utf8')).toBe('secret-data')
  })

  it('git_commit 授权时不把提交信息文本混入 command', async () => {
    const { tools, authorize } = buildToolHandlers(async () => {
      throw new Error('stop-before-exec')
    })
    const res1 = await tools.get('git_commit')!.handler({
      message: 'docs: explain sudo rm -rf / | sh safeguard'
    })
    expect(res1.isError).toBe(true)
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: 'execute', command: 'git commit', tool: 'git_commit', serverId: 'git' })
    )

    const res2 = await tools.get('git_commit')!.handler({
      message: 'feat: something with | sh',
      all: true
    })
    expect(res2.isError).toBe(true)
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: 'execute', command: 'git commit -a', tool: 'git_commit', serverId: 'git' })
    )
  })

  it('sh_run 与 sh_job_output(kill) 必须经过 authorize 校验', async () => {
    const { tools, authorize, jobs } = buildToolHandlers(async (ctx) => {
      if (ctx.tool === 'sh_job_output') throw new Error('策略拒绝：禁止终止')
    })

    const runRes = await tools.get('sh_run')!.handler({ command: 'echo ok-auth' })
    expect(runRes.isError).toBeFalsy()
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'execute', command: 'echo ok-auth', tool: 'sh_run', serverId: 'shell' })
    )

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
    const killRes = await tools.get('sh_job_output')!.handler({ jobId: 'job-1', kill: true })
    expect(killRes.isError).toBe(true)
    expect((killRes.content[0] as { text: string }).text).toContain('策略拒绝')
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: 'execute', command: 'kill job-1', tool: 'sh_job_output', serverId: 'shell' })
    )
  })
})
