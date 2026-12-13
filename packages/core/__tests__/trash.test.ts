import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { moveToTrash, moveToTrashAsync, pruneExpiredTrash } from '../src/audit/trash.js'

let tmp: string
let home: string
const originalHome = process.env.MCP_CENTER_HOME

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'core-trash-')))
  home = path.join(tmp, 'home')
  process.env.MCP_CENTER_HOME = home
})

afterAll(() => {
  if (originalHome === undefined) delete process.env.MCP_CENTER_HOME
  else process.env.MCP_CENTER_HOME = originalHome
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('moveToTrash & pruneExpiredTrash', () => {
  it('同名文件连续删除进入不同条目', () => {
    const dirA = path.join(tmp, 'a')
    const dirB = path.join(tmp, 'b')
    fs.mkdirSync(dirA, { recursive: true })
    fs.mkdirSync(dirB, { recursive: true })
    const first = path.join(dirA, 'package.json')
    const second = path.join(dirB, 'package.json')
    fs.writeFileSync(first, '{"a":1}')
    fs.writeFileSync(second, '{"b":2}')

    const trashA = moveToTrash(first)
    const trashB = moveToTrash(second)

    expect(trashA).not.toBe(trashB)
    expect(path.dirname(trashA)).not.toBe(path.dirname(trashB))
    expect(fs.readFileSync(trashA, 'utf8')).toBe('{"a":1}')
    expect(fs.readFileSync(trashB, 'utf8')).toBe('{"b":2}')
    expect(fs.existsSync(first)).toBe(false)
    expect(fs.existsSync(second)).toBe(false)
  })

  it('目录整体移入回收站而不是逐个复制', () => {
    const dir = path.join(tmp, 'tree')
    fs.mkdirSync(path.join(dir, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'nested/file.txt'), 'x')

    const trashed = moveToTrash(dir)
    expect(fs.existsSync(dir)).toBe(false)
    expect(fs.readFileSync(path.join(trashed, 'nested/file.txt'), 'utf8')).toBe('x')
  })

  it('拒绝把回收站的祖先目录移入回收站', async () => {
    fs.mkdirSync(home, { recursive: true })
    expect(() => moveToTrash(home)).toThrow(/祖先目录/)
    expect(() => moveToTrash(tmp)).toThrow(/祖先目录/)
    await expect(moveToTrashAsync(home)).rejects.toThrow(/祖先目录/)
  })

  it('moveToTrashAsync 支持异步移入回收站并在非 EXDEV 错误时抛出', async () => {
    const file = path.join(tmp, 'async-trash.txt')
    fs.writeFileSync(file, 'hello')
    const trashed = await moveToTrashAsync(file)
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.readFileSync(trashed, 'utf8')).toBe('hello')
    await expect(moveToTrashAsync(path.join(tmp, 'does-not-exist-xyz'))).rejects.toThrow()
  })

  it('pruneExpiredTrash 按保留天数清理过期条目，保留新条目', () => {
    const trashRoot = path.join(tmp, 'prune-trash')
    const oldEntry = path.join(trashRoot, 'old-item')
    const freshEntry = path.join(trashRoot, 'fresh-item')
    fs.mkdirSync(oldEntry, { recursive: true })
    fs.mkdirSync(freshEntry, { recursive: true })
    fs.writeFileSync(path.join(oldEntry, 'a.txt'), 'old')
    fs.writeFileSync(path.join(freshEntry, 'b.txt'), 'fresh')

    const now = Date.UTC(2026, 11, 12)
    const twentyDaysAgo = new Date(now - 20 * 24 * 60 * 60 * 1000)
    const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000)
    fs.utimesSync(oldEntry, twentyDaysAgo, twentyDaysAgo)
    fs.utimesSync(freshEntry, twoDaysAgo, twoDaysAgo)

    expect(pruneExpiredTrash(trashRoot, 14, now)).toBe(1)
    expect(fs.existsSync(oldEntry)).toBe(false)
    expect(fs.existsSync(freshEntry)).toBe(true)
  })
})
