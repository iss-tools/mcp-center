import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { McpDeps, ToolRegistrar } from '@iss-ai/mcp-center-mcp-kit'
import { registerFsTools } from '../src/fs.js'

type ToolHandler = (
  args: Record<string, unknown>
) => Promise<{ content: { type: string; text: string }[]; isError?: boolean }>

let tmp: string
let outside: string
let originalHome: string | undefined

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-files-')))
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-files-out-')))
  originalHome = process.env.MCP_CENTER_HOME
  process.env.MCP_CENTER_HOME = path.join(outside, 'home')
})

afterAll(() => {
  if (originalHome === undefined) delete process.env.MCP_CENTER_HOME
  else process.env.MCP_CENTER_HOME = originalHome
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
})

function setup(authorizeImpl?: McpDeps['authorize']) {
  const handlers = new Map<string, ToolHandler>()
  const registrar: ToolRegistrar = {
    register(name, _description, _schema, _operation, handler) {
      handlers.set(name, handler as unknown as ToolHandler)
    }
  }
  const authorize = vi.fn(authorizeImpl ?? (async () => undefined))
  const deps: McpDeps = {
    serverId: 'files',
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
  registerFsTools(registrar, deps)
  return { handlers, authorize }
}

describe('文件工具集安全修复', () => {
  it('fs_list 使用 lstat，不跟踪并暴露工作区外符号链接目标大小', async () => {
    const outFile = path.join(outside, 'big.txt')
    fs.writeFileSync(outFile, 'x'.repeat(2048))
    const link = path.join(tmp, 'ext-link')
    fs.symlinkSync(outFile, link)

    const { handlers } = setup()
    const result = await handlers.get('fs_list')!({ path: '.' })
    expect(result.isError).toBeFalsy()
    const payload = JSON.parse(result.content[0].text) as {
      entries: Array<{ name: string; type: string; size: number }>
    }
    const row = payload.entries.find((item) => item.name === 'ext-link')
    expect(row?.type).toBe('link')
    expect(row?.size).not.toBe(2048)
    fs.unlinkSync(link)
  })

  it('fs_edit 读取前校验 5MB 上限', async () => {
    const huge = path.join(tmp, 'huge.txt')
    fs.writeFileSync(huge, '')
    fs.truncateSync(huge, 5 * 1024 * 1024 + 10)

    const { handlers } = setup()
    const result = await handlers.get('fs_edit')!({ path: 'huge.txt', oldText: 'a', newText: 'b' })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('文件过大')
    fs.unlinkSync(huge)
  })

  it('fs_delete 删除符号链接时只校验父目录并 unlink 链接本身，不删目标文件', async () => {
    const outTarget = path.join(outside, 'precious.txt')
    fs.writeFileSync(outTarget, 'keep-me')
    const link = path.join(tmp, 'link-to-outside')
    fs.symlinkSync(outTarget, link)

    const { handlers, authorize } = setup()
    const result = await handlers.get('fs_delete')!({ path: 'link-to-outside' })
    expect(result.isError).toBeFalsy()
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'delete',
        targetPath: tmp,
        tool: 'fs_delete'
      })
    )
    expect(fs.existsSync(link)).toBe(false)
    expect(fs.existsSync(outTarget)).toBe(true)
    expect(fs.readFileSync(outTarget, 'utf8')).toBe('keep-me')
  })

  it('审批期间目标路径被符号链接替换时，fs_read / fs_write / fs_edit / fs_delete 均拒绝', async () => {
    const outSecret = path.join(outside, 'secret.txt')
    fs.writeFileSync(outSecret, 'secret-data')

    const makeSwapper = (rel: string) => {
      const full = path.join(tmp, rel)
      fs.writeFileSync(full, 'safe-content')
      return async () => {
        fs.unlinkSync(full)
        fs.symlinkSync(outSecret, full)
      }
    }

    for (const [tool, extra] of [
      ['fs_read', {}],
      ['fs_write', { content: 'new' }],
      ['fs_edit', { oldText: 'safe', newText: 'changed' }],
      ['fs_delete', { permanent: true }]
    ] as const) {
      const rel = `toctou-${tool}.txt`
      const { handlers } = setup(makeSwapper(rel))
      const result = await handlers.get(tool)!({ path: rel, ...extra })
      expect(result.isError).toBe(true)
      expect(result.content[0].text).toContain('发生变化')
      fs.unlinkSync(path.join(tmp, rel))
    }

    expect(fs.readFileSync(outSecret, 'utf8')).toBe('secret-data')
  })
})
