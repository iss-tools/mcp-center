import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  fsAppend,
  fsCopy,
  fsDelete,
  fsEdit,
  fsFind,
  fsList,
  fsMkdir,
  fsMove,
  fsRead,
  fsSearch,
  fsStat,
  fsToolMap,
  fsToolsSchema,
  fsTree,
  fsWrite
} from '../src/index.js'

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
    const expected = [
      'fs_list',
      'fs_tree',
      'fs_stat',
      'fs_find',
      'fs_search',
      'fs_read',
      'fs_write',
      'fs_append',
      'fs_edit',
      'fs_mkdir',
      'fs_move',
      'fs_copy',
      'fs_delete'
    ]
    expect(fsToolsSchema.map((s) => s.name)).toEqual(expected)
    expect(Object.keys(fsToolMap)).toEqual(expected)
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

  it('fsStat 返回文件、目录、符号链接与不存在路径的元信息', async () => {
    await fsWrite({ path: 'stat-file.txt', content: 'abc' }, { workspace: tmp })
    const fileStat = await fsStat({ path: 'stat-file.txt' }, { workspace: tmp })
    expect(fileStat.exists).toBe(true)
    expect(fileStat.type).toBe('file')
    expect(fileStat.size).toBe(3)
    expect(fileStat.isSymlink).toBe(false)

    const missingStat = await fsStat({ path: 'no-such-file.txt' }, { workspace: tmp })
    expect(missingStat.exists).toBe(false)
    expect(missingStat.type).toBeUndefined()

    const linkPath = path.join(tmp, 'stat-link')
    fs.symlinkSync(path.join(tmp, 'stat-file.txt'), linkPath)
    const linkStat = await fsStat({ path: 'stat-link' }, { workspace: tmp })
    expect(linkStat.exists).toBe(true)
    expect(linkStat.type).toBe('link')
    expect(linkStat.isSymlink).toBe(true)
    expect(linkStat.realPath).toBe(path.join(tmp, 'stat-file.txt'))
    fs.unlinkSync(linkPath)
  })

  it('fsWrite / fsAppend / fsRead / fsEdit 正常工作，fsEdit 校验 5MB 上限', async () => {
    await fsWrite({ path: 'hello.txt', content: 'hello world' }, { workspace: tmp })
    await fsAppend({ path: 'hello.txt', content: 'second line', newline: true }, { workspace: tmp })
    const readOut = await fsRead({ path: 'hello.txt' }, { workspace: tmp })
    expect(readOut).toContain('hello world\nsecond line')

    await fsEdit({ path: 'hello.txt', oldText: 'world', newText: 'mcp' }, { workspace: tmp })
    expect(fs.readFileSync(path.join(tmp, 'hello.txt'), 'utf8')).toBe('hello mcp\nsecond line')

    const huge = path.join(tmp, 'huge.txt')
    fs.writeFileSync(huge, '')
    fs.truncateSync(huge, 5 * 1024 * 1024 + 10)
    await expect(fsEdit({ path: 'huge.txt', oldText: 'a', newText: 'b' }, { workspace: tmp })).rejects.toThrow(
      '文件过大'
    )
    fs.unlinkSync(huge)
  })

  it('fsMkdir / fsCopy / fsMove 正常执行且默认拒绝覆盖已有目标', async () => {
    await fsMkdir({ path: 'nested/dir' }, { workspace: tmp })
    expect(fs.statSync(path.join(tmp, 'nested/dir')).isDirectory()).toBe(true)

    await fsWrite({ path: 'nested/dir/a.txt', content: 'alpha' }, { workspace: tmp })
    await fsCopy({ from: 'nested/dir/a.txt', to: 'nested/dir/b.txt' }, { workspace: tmp })
    expect(fs.readFileSync(path.join(tmp, 'nested/dir/b.txt'), 'utf8')).toBe('alpha')

    await expect(fsCopy({ from: 'nested/dir/a.txt', to: 'nested/dir/b.txt' }, { workspace: tmp })).rejects.toThrow(
      '目标路径已存在'
    )

    await fsWrite({ path: 'nested/dir/a.txt', content: 'beta' }, { workspace: tmp })
    await fsCopy({ from: 'nested/dir/a.txt', to: 'nested/dir/b.txt', overwrite: true }, { workspace: tmp })
    expect(fs.readFileSync(path.join(tmp, 'nested/dir/b.txt'), 'utf8')).toBe('beta')

    await fsMove({ from: 'nested/dir/b.txt', to: 'nested/moved.txt' }, { workspace: tmp })
    expect(fs.existsSync(path.join(tmp, 'nested/dir/b.txt'))).toBe(false)
    expect(fs.readFileSync(path.join(tmp, 'nested/moved.txt'), 'utf8')).toBe('beta')
  })

  it('fsTree / fsFind / fsSearch 支持目录树、glob、正则与上下文行并忽略 node_modules 与二进制', async () => {
    const root = path.join(tmp, 'search-case')
    fs.mkdirSync(path.join(root, 'src'), { recursive: true })
    fs.mkdirSync(path.join(root, 'node_modules/pkg'), { recursive: true })
    fs.writeFileSync(path.join(root, 'src/app.ts'), 'line1\nexport const greet = "HelloMCP"\nline3\n')
    fs.writeFileSync(path.join(root, 'src/readme.md'), 'HelloMCP in docs\n')
    fs.writeFileSync(path.join(root, 'node_modules/pkg/index.ts'), 'HelloMCP ignored\n')
    fs.writeFileSync(path.join(root, 'src/bin.dat'), Buffer.from([0, 72, 101, 108, 108, 111]))

    const tree = await fsTree({ path: 'search-case', maxDepth: 3 }, { workspace: tmp })
    expect(tree.tree).toContain('src/')
    expect(tree.tree).toContain('app.ts')
    expect(tree.tree).not.toContain('node_modules')

    const found = await fsFind({ path: 'search-case', pattern: '*.ts', type: 'file' }, { workspace: tmp })
    expect(found.matches.map((m) => m.path)).toEqual(['src/app.ts'])

    const searched = await fsSearch(
      { path: 'search-case', query: 'Hello\\w+', regex: true, include: '*.ts', contextLines: 1 },
      { workspace: tmp }
    )
    expect(searched.count).toBe(1)
    expect(searched.matches[0]).toMatchObject({
      file: 'src/app.ts',
      line: 2,
      before: ['line1'],
      after: ['line3']
    })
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
