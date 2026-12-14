import fs from 'node:fs/promises'
import path from 'node:path'
import { MAX_FILE_BYTES, applyEdit, defaultMoveToTrash, relativeToWorkspace, resolvePath } from './helpers.js'
import type { FsContext, FsEntry, FsListResult, FsStatResult } from './types.js'

export async function fsList(args: { path?: string; limit?: number }, ctx: FsContext): Promise<FsListResult> {
  const target = resolvePath(args.path ?? '.', ctx.workspace)
  const stat = await fs.stat(target)
  if (!stat.isDirectory()) throw new Error(`不是目录：${target}`)

  const limit = Number(args.limit ?? 500)
  const entries = (await fs.readdir(target, { withFileTypes: true }))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, limit)

  const rows: FsEntry[] = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(target, entry.name)
      let size = 0
      let mtime = ''
      try {
        const item = await fs.lstat(full)
        size = item.size
        mtime = item.mtime.toISOString()
      } catch {
        // broken symlink or permission issue
      }
      return {
        name: entry.name,
        type: entry.isDirectory() ? 'dir' : entry.isSymbolicLink() ? 'link' : 'file',
        size,
        modified: mtime
      }
    })
  )

  return {
    path: target,
    relative: relativeToWorkspace(ctx.workspace, target),
    count: rows.length,
    entries: rows
  }
}

export async function fsStat(args: { path: string }, ctx: FsContext): Promise<FsStatResult> {
  const target = resolvePath(args.path, ctx.workspace)
  const relative = relativeToWorkspace(ctx.workspace, target)
  let stat: Awaited<ReturnType<typeof fs.lstat>>
  try {
    stat = await fs.lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { path: target, relative, exists: false }
    }
    throw error
  }

  const isSymlink = stat.isSymbolicLink()
  let realPath: string | undefined
  if (isSymlink) {
    try {
      realPath = await fs.realpath(target)
    } catch {
      // broken symlink
    }
  }

  const type = isSymlink ? 'link' : stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other'
  return {
    path: target,
    relative,
    exists: true,
    type,
    size: stat.size,
    modified: stat.mtime.toISOString(),
    created: stat.birthtime.toISOString(),
    isSymlink,
    ...(realPath ? { realPath } : {})
  }
}

export async function fsRead(
  args: { path: string; offset?: number; limit?: number; numbered?: boolean },
  ctx: FsContext
): Promise<string> {
  const target = resolvePath(args.path, ctx.workspace)
  const stat = await fs.stat(target)
  if (!stat.isFile()) throw new Error(`不是文件：${target}`)
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`文件过大（${stat.size} 字节），请使用 sh_run + head/tail 分段读取`)
  }

  const buffer = await fs.readFile(target)
  if (buffer.includes(0)) throw new Error('检测到二进制内容，fs_read 仅支持文本文件')

  const lines = buffer.toString('utf8').split(/\r?\n/)
  const offset = Math.max(1, Number(args.offset ?? 1))
  const limit = Math.max(1, Number(args.limit ?? 400))
  const slice = lines.slice(offset - 1, offset - 1 + limit)
  const body = args.numbered
    ? slice.map((line, index) => `${String(offset + index).padStart(5, ' ')}\t${line}`).join('\n')
    : slice.join('\n')

  const header = `# ${relativeToWorkspace(ctx.workspace, target)} (${stat.size} bytes, 显示第 ${offset}-${Math.min(offset + limit - 1, lines.length)} 行 / 共 ${lines.length} 行)`
  return `${header}\n${body}`
}

export async function fsWrite(
  args: { path: string; content: string; createDirs?: boolean },
  ctx: FsContext
): Promise<string> {
  const target = resolvePath(args.path, ctx.workspace)
  try {
    if ((await fs.stat(target)).isDirectory()) throw new Error(`目标是目录：${target}`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (args.createDirs !== false) await fs.mkdir(path.dirname(target), { recursive: true })

  const content = String(args.content ?? '')
  // fs_read 的上限是 5MB；写入同样设上限，避免一次调用把整份文件塞进内存并写坏磁盘。
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    throw new Error('内容过大（超过 5MB），请改用 sh_run + 分段写入')
  }
  await fs.writeFile(target, content, 'utf8')
  return `已写入 ${content.length} 字符到 ${relativeToWorkspace(ctx.workspace, target)}`
}

export async function fsAppend(
  args: { path: string; content: string; createDirs?: boolean; newline?: boolean },
  ctx: FsContext
): Promise<string> {
  const target = resolvePath(args.path, ctx.workspace)
  let existingSize = 0
  let needsLeadingNewline = false
  try {
    const stat = await fs.stat(target)
    if (stat.isDirectory()) throw new Error(`目标是目录：${target}`)
    existingSize = stat.size
    if (args.newline && existingSize > 0) {
      const fh = await fs.open(target, 'r')
      try {
        const last = Buffer.alloc(1)
        await fh.read(last, 0, 1, existingSize - 1)
        needsLeadingNewline = last[0] !== 0x0a
      } finally {
        await fh.close()
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  if (args.createDirs !== false) await fs.mkdir(path.dirname(target), { recursive: true })

  const chunk = `${needsLeadingNewline ? '\n' : ''}${String(args.content ?? '')}`
  const chunkBytes = Buffer.byteLength(chunk, 'utf8')
  if (existingSize + chunkBytes > MAX_FILE_BYTES) {
    throw new Error('追加后文件超过 5MB 上限，请改用 sh_run 分段处理')
  }
  await fs.appendFile(target, chunk, 'utf8')
  return `已追加 ${chunk.length} 字符到 ${relativeToWorkspace(ctx.workspace, target)}`
}

export async function fsEdit(
  args: { path: string; oldText: string; newText: string; replaceAll?: boolean },
  ctx: FsContext
): Promise<string> {
  const target = resolvePath(args.path, ctx.workspace)
  const stat = await fs.stat(target)
  if (!stat.isFile()) throw new Error(`不是文件：${target}`)
  if (stat.size > MAX_FILE_BYTES) {
    throw new Error(`文件过大（${stat.size} 字节），请使用 sh_run 分段处理`)
  }

  const buffer = await fs.readFile(target)
  if (buffer.includes(0)) throw new Error('检测到二进制内容，fs_edit 仅支持文本文件')

  const content = buffer.toString('utf8')
  const oldText = String(args.oldText ?? '')
  if (!oldText) throw new Error('oldText 不能为空')

  const { updated, count } = applyEdit(content, oldText, String(args.newText ?? ''), args.replaceAll === true)
  if (count === 0) throw new Error('未找到要替换的文本')
  if (count > 1 && args.replaceAll !== true) {
    throw new Error(`匹配到 ${count} 处，请提供更多上下文或设置 replaceAll=true`)
  }

  await fs.writeFile(target, updated, 'utf8')
  return `已替换 ${args.replaceAll ? count : 1} 处，写入 ${relativeToWorkspace(ctx.workspace, target)}`
}

export async function fsMkdir(args: { path: string; recursive?: boolean }, ctx: FsContext): Promise<string> {
  const target = resolvePath(args.path, ctx.workspace)
  await fs.mkdir(target, { recursive: args.recursive !== false })
  return `已创建目录 ${relativeToWorkspace(ctx.workspace, target)}`
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function fsMove(args: { from: string; to: string; overwrite?: boolean }, ctx: FsContext): Promise<string> {
  const from = resolvePath(args.from, ctx.workspace)
  const to = resolvePath(args.to, ctx.workspace)
  if (!(await pathExists(from))) throw new Error(`源路径不存在：${from}`)
  if (from === to) return `源路径与目标路径相同，无需移动：${relativeToWorkspace(ctx.workspace, from)}`

  const destExists = await pathExists(to)
  if (destExists && !args.overwrite) {
    throw new Error(`目标路径已存在：${to}（如需覆盖请设置 overwrite=true）`)
  }

  await fs.mkdir(path.dirname(to), { recursive: true })
  if (destExists) {
    await fs.rm(to, { recursive: true, force: true })
  }

  try {
    await fs.rename(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    await fs.cp(from, to, { recursive: true, verbatimSymlinks: true })
    await fs.rm(from, { recursive: true, force: true })
  }
  return `已移动 ${relativeToWorkspace(ctx.workspace, from)} → ${relativeToWorkspace(ctx.workspace, to)}`
}

export async function fsCopy(
  args: { from: string; to: string; recursive?: boolean; overwrite?: boolean },
  ctx: FsContext
): Promise<string> {
  const from = resolvePath(args.from, ctx.workspace)
  const to = resolvePath(args.to, ctx.workspace)
  let stat: Awaited<ReturnType<typeof fs.lstat>>
  try {
    stat = await fs.lstat(from)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`源路径不存在：${from}`, { cause: error })
    }
    throw error
  }

  if (stat.isDirectory() && args.recursive === false) {
    throw new Error('源路径是目录，复制目录需保持 recursive=true')
  }
  if (from === to) throw new Error(`源路径与目标路径相同：${from}`)

  const destExists = await pathExists(to)
  if (destExists && !args.overwrite) {
    throw new Error(`目标路径已存在：${to}（如需覆盖请设置 overwrite=true）`)
  }

  await fs.mkdir(path.dirname(to), { recursive: true })
  await fs.cp(from, to, {
    recursive: args.recursive !== false,
    force: Boolean(args.overwrite),
    errorOnExist: !args.overwrite,
    verbatimSymlinks: true
  })
  return `已复制 ${relativeToWorkspace(ctx.workspace, from)} → ${relativeToWorkspace(ctx.workspace, to)}`
}

export async function fsDelete(
  args: { path: string; recursive?: boolean; permanent?: boolean; expectSymlink?: boolean },
  ctx: FsContext
): Promise<string> {
  const target = resolvePath(args.path, ctx.workspace)
  let stat: Awaited<ReturnType<typeof fs.lstat>>
  try {
    stat = await fs.lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`路径不存在：${target}`, { cause: error })
    }
    throw error
  }

  if (args.expectSymlink === true && !stat.isSymbolicLink()) {
    throw new Error(`目标类型在审批期间发生变化，已拒绝删除：${args.path}`)
  }
  if (args.expectSymlink === false && stat.isSymbolicLink()) {
    throw new Error(`目标类型在审批期间发生变化，已拒绝删除：${args.path}`)
  }

  if (stat.isSymbolicLink()) {
    await fs.unlink(target)
    return `已删除符号链接 ${relativeToWorkspace(ctx.workspace, target)}`
  }

  if (stat.isDirectory() && !args.recursive) {
    const entries = await fs.readdir(target)
    if (entries.length > 0) throw new Error('目录非空，需设置 recursive=true')
  }

  if (args.permanent) {
    await fs.rm(target, { recursive: Boolean(args.recursive), force: true })
    return `已永久删除 ${relativeToWorkspace(ctx.workspace, target)}`
  }

  const moveToTrash = ctx.moveToTrash ?? defaultMoveToTrash
  const trash = await moveToTrash(target)
  return `已移入回收站：${trash}`
}
