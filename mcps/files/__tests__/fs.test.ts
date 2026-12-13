import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fsDelete, fsEdit, fsList, fsRead, fsToolMap, fsToolsSchema, fsWrite } from '../src/index.js'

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

describe('文件工具集纯函数与 schema', () => {
  it('导出完整 tools schema 与 tool map', () => {
    expect(fsToolsSchema.map((s) => s.name)).toEqual(['fs_list', 'fs_read', 'fs_write', 'fs_edit', 'fs_delete'])
    expect(Object.keys(fsToolMap)).toEqual(['fs_list', 'fs_read', 'fs_write', 'fs_edit', 'fs_delete'])
  })

  it('fsList 使用 lstat，不跟踪并暴露工作区外符号链接目标大小', async () => {
    const outFile = path.join(outside, 'big.txt')
    fs.writeFileSync(outFile, 'x'.repeat(2048))
    const link = path.join(tmp, 'ext-link')
    fs.symlinkSync(outFile, link)

    const payload = await fsList({ path: '.' }, { workspace: tmp })
    const row = payload.entries.find((item) => item.name === 'ext-link')
    expect(row?.type).toBe('link')
    expect(row?.size).not.toBe(2048)
    fs.unlinkSync(link)
  })

  it('fsWrite / fsRead / fsEdit 正常工作，fsEdit 校验 5MB 上限', async () => {
    await fsWrite({ path: 'hello.txt', content: 'hello world' }, { workspace: tmp })
    const readOut = await fsRead({ path: 'hello.txt' }, { workspace: tmp })
    expect(readOut).toContain('hello world')

    await fsEdit({ path: 'hello.txt', oldText: 'world', newText: 'mcp' }, { workspace: tmp })
    expect(fs.readFileSync(path.join(tmp, 'hello.txt'), 'utf8')).toBe('hello mcp')

    const huge = path.join(tmp, 'huge.txt')
    fs.writeFileSync(huge, '')
    fs.truncateSync(huge, 5 * 1024 * 1024 + 10)
    await expect(fsEdit({ path: 'huge.txt', oldText: 'a', newText: 'b' }, { workspace: tmp })).rejects.toThrow(
      '文件过大'
    )
    fs.unlinkSync(huge)
  })

  it('fsDelete 删除符号链接时只 unlink 链接本身，不删目标文件', async () => {
    const outTarget = path.join(outside, 'precious.txt')
    fs.writeFileSync(outTarget, 'keep-me')
    const link = path.join(tmp, 'link-to-outside')
    fs.symlinkSync(outTarget, link)

    const msg = await fsDelete({ path: 'link-to-outside', expectSymlink: true }, { workspace: tmp })
    expect(msg).toContain('已删除符号链接')
    expect(fs.existsSync(link)).toBe(false)
    expect(fs.existsSync(outTarget)).toBe(true)
    expect(fs.readFileSync(outTarget, 'utf8')).toBe('keep-me')
  })
})
