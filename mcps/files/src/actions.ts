import fs from 'node:fs/promises'
import path from 'node:path'
import { MAX_FILE_BYTES, applyEdit, defaultMoveToTrash, relativeToWorkspace, resolvePath } from './helpers.js'
import type { FsContext, FsEntry, FsListResult } from './types.js'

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
