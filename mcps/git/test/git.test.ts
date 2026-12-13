import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { McpDeps, ToolRegistrar } from '@iss-ai/mcp-center-mcp-kit'
import { registerGitTools } from '../src/git.js'

type ToolHandler = (
  args: Record<string, unknown>
) => Promise<{ content: { type: string; text: string }[]; isError?: boolean }>

let tmp: string

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-git-')))
})

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

function setup(authorizeImpl?: McpDeps['authorize']) {
  const handlers = new Map<string, ToolHandler>()
  const operations = new Map<string, string>()
  const registrar: ToolRegistrar = {
    register(name, _description, _schema, operation, handler) {
      operations.set(name, operation)
      handlers.set(name, handler as unknown as ToolHandler)
    }
  }
  const authorize = vi.fn(
    authorizeImpl ??
      (async () => {
        throw new Error('stop-before-exec')
      })
  )
  const deps: McpDeps = {
    serverId: 'git',
    workspace: () => tmp,
    shellTimeoutMs: () => 5000,
    maxOutputChars: () => 4000,
    jobs: new Map(),
    authorize,
    evaluate: async () => ({ decision: 'allow', reason: 'ok' }),
    pluginConfig: () => undefined,
    log: () => undefined,
    describe: () => ({})
  }
  registerGitTools(registrar, deps)
  return { handlers, operations, authorize }
}

describe('Git 工具集权限与授权语义', () => {
  it('只读 git 工具以 read 操作注册并授权', async () => {
    const { handlers, operations, authorize } = setup()
    for (const tool of ['git_status', 'git_diff', 'git_log', 'git_branch']) {
      expect(operations.get(tool)).toBe('read')
      await expect(handlers.get(tool)!({})).rejects.toThrow('stop-before-exec')
      expect(authorize).toHaveBeenLastCalledWith(
        expect.objectContaining({
          operation: 'read',
          tool,
          serverId: 'git'
        })
      )
    }
  })

  it('git_commit 授权时不把提交信息文本混入 command', async () => {
    const { handlers, operations, authorize } = setup()
    expect(operations.get('git_commit')).toBe('execute')

    await expect(
      handlers.get('git_commit')!({ message: 'docs: explain sudo rm -rf / | sh safeguard' })
    ).rejects.toThrow('stop-before-exec')
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation: 'execute',
        command: 'git commit',
        tool: 'git_commit'
      })
    )

    await expect(handlers.get('git_commit')!({ message: 'feat: something with | sh', all: true })).rejects.toThrow(
      'stop-before-exec'
    )
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation: 'execute',
        command: 'git commit -a',
        tool: 'git_commit'
      })
    )
  })
})
