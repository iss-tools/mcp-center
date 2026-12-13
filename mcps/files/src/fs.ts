import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { McpDeps, ToolRegistrar } from '@iss-ai/mcp-center-mcp-kit'
import { fail, json, moveToTrashAsync, ok, realPathFor, relativeTo, resolvePath } from '@iss-ai/mcp-center-mcp-kit'
import { applyEdit } from './edit.js'

const MAX_FILE_BYTES = 5 * 1024 * 1024

/** 文件工具：每一步都先按 realpath 规范化，再交给策略插件判定；I/O 全异步避免阻塞事件循环。 */
export function registerFsTools({ register }: ToolRegistrar, deps: McpDeps): void {
  const workspace = () => deps.workspace()
  const check = (operation: 'read' | 'write' | 'delete', target: string, tool: string) =>
    deps.authorize({ operation, cwd: workspace(), targetPath: target, tool, serverId: deps.serverId })

  register(
    'fs_list',
    '列出目录内容（目录优先，含大小与修改时间）',
    {
      path: z.string().optional().describe('目录路径，默认工作区根目录'),
      limit: z.number().int().min(1).max(2000).optional()
    },
    'read',
    async (args) => {
      const rawPath = (args.path as string) ?? '.'
      const target = realPathFor(rawPath, workspace())
      await check('read', target, 'fs_list')
      if (realPathFor(rawPath, workspace()) !== target) {
        return fail(`目标路径在审批期间发生变化，已拒绝操作：${rawPath}`)
      }

      const stat = await fs.stat(target)
      if (!stat.isDirectory()) return fail(`不是目录：${target}`)

      const limit = Number(args.limit ?? 500)
      const entries = (await fs.readdir(target, { withFileTypes: true }))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .slice(0, limit)
      const rows = await Promise.all(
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

      return ok(
        json({
          path: target,
          relative: relativeTo(workspace(), target),
          count: rows.length,
          entries: rows
        })
      )
    }
  )

  register(
    'fs_read',
    '读取文本文件内容，可按行偏移与数量分页',
    {
      path: z.string().describe('文件路径'),
      offset: z.number().int().min(1).optional().describe('起始行，默认 1'),
      limit: z.number().int().min(1).max(4000).optional().describe('读取行数，默认 400'),
      numbered: z.boolean().optional().describe('是否输出行号')
    },
    'read',
    async (args) => {
      const rawPath = args.path as string
      const target = realPathFor(rawPath, workspace())
      await check('read', target, 'fs_read')
      if (realPathFor(rawPath, workspace()) !== target) {
        return fail(`目标路径在审批期间发生变化，已拒绝读取：${rawPath}`)
      }

      const stat = await fs.stat(target)
      if (!stat.isFile()) return fail(`不是文件：${target}`)
      if (stat.size > MAX_FILE_BYTES) {
        return fail(`文件过大（${stat.size} 字节），请使用 sh_run + head/tail 分段读取`)
      }

      const buffer = await fs.readFile(target)
      if (buffer.includes(0)) return fail('检测到二进制内容，fs_read 仅支持文本文件')

      const lines = buffer.toString('utf8').split(/\r?\n/)
      const offset = Math.max(1, Number(args.offset ?? 1))
      const limit = Math.max(1, Number(args.limit ?? 400))
      const slice = lines.slice(offset - 1, offset - 1 + limit)
      const body = args.numbered
        ? slice.map((line, index) => `${String(offset + index).padStart(5, ' ')}\t${line}`).join('\n')
        : slice.join('\n')

      const header = `# ${relativeTo(workspace(), target)} (${stat.size} bytes, 显示第 ${offset}-${Math.min(offset + limit - 1, lines.length)} 行 / 共 ${lines.length} 行)`
      return ok(`${header}\n${body}`)
    }
  )

  register(
    'fs_write',
    '创建或覆盖文本文件（自动创建父目录），写入前会经过路径策略校验',
    {
      path: z.string().describe('文件路径'),
      content: z.string().describe('完整文件内容'),
      createDirs: z.boolean().optional().describe('是否自动创建父目录，默认 true')
    },
    'write',
    async (args) => {
      const rawPath = args.path as string
      const target = realPathFor(rawPath, workspace())
      await check('write', target, 'fs_write')
      if (realPathFor(rawPath, workspace()) !== target) {
        return fail(`目标路径在审批期间发生变化，已拒绝写入：${rawPath}`)
      }

      try {
        if ((await fs.stat(target)).isDirectory()) return fail(`目标是目录：${target}`)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (args.createDirs !== false) await fs.mkdir(path.dirname(target), { recursive: true })

      const content = String(args.content ?? '')
      // fs_read 的上限是 5MB；写入同样设上限，避免一次调用把整份文件塞进内存并写坏磁盘。
      if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
        return fail('内容过大（超过 5MB），请改用 sh_run + 分段写入')
      }
      await fs.writeFile(target, content, 'utf8')
      return ok(`已写入 ${content.length} 字符到 ${relativeTo(workspace(), target)}`)
    }
  )

  register(
    'fs_edit',
    '对文件做精确文本替换，默认要求匹配唯一',
    {
      path: z.string().describe('文件路径'),
      oldText: z.string().describe('要替换的原文本'),
      newText: z.string().describe('替换后的文本'),
      replaceAll: z.boolean().optional().describe('匹配多处时是否全部替换')
    },
    'write',
    async (args) => {
      const rawPath = args.path as string
      const target = realPathFor(rawPath, workspace())
      await check('write', target, 'fs_edit')
      if (realPathFor(rawPath, workspace()) !== target) {
        return fail(`目标路径在审批期间发生变化，已拒绝编辑：${rawPath}`)
      }

      const stat = await fs.stat(target)
      if (!stat.isFile()) return fail(`不是文件：${target}`)
      if (stat.size > MAX_FILE_BYTES) {
        return fail(`文件过大（${stat.size} 字节），请使用 sh_run 分段处理`)
      }

      const buffer = await fs.readFile(target)
      if (buffer.includes(0)) return fail('检测到二进制内容，fs_edit 仅支持文本文件')

      const content = buffer.toString('utf8')
      const oldText = String(args.oldText ?? '')
      if (!oldText) return fail('oldText 不能为空')

      const { updated, count } = applyEdit(content, oldText, String(args.newText ?? ''), args.replaceAll === true)
      if (count === 0) return fail('未找到要替换的文本')
      if (count > 1 && args.replaceAll !== true) {
        return fail(`匹配到 ${count} 处，请提供更多上下文或设置 replaceAll=true`)
      }

      await fs.writeFile(target, updated, 'utf8')
      return ok(`已替换 ${args.replaceAll ? count : 1} 处，写入 ${relativeTo(workspace(), target)}`)
    }
  )

  register(
    'fs_delete',
    '删除文件或目录，默认移入本地回收站而不是永久删除',
    {
      path: z.string().describe('目标路径'),
      recursive: z.boolean().optional().describe('目录是否递归删除，默认 false'),
      permanent: z.boolean().optional().describe('是否永久删除，默认 false（移入回收站）')
    },
    'delete',
    async (args) => {
      const rawPath = args.path as string
      const unresolved = resolvePath(rawPath, workspace())

      let lstat: Awaited<ReturnType<typeof fs.lstat>>
      try {
        lstat = await fs.lstat(unresolved)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          const target = realPathFor(rawPath, workspace())
          await check('delete', target, 'fs_delete')
          return fail(`路径不存在：${target}`)
        }
        throw error
      }

      // 符号链接只校验其父目录授权并直接 unlink 链接本身，避免顺着链接删掉外部目标。
      if (lstat.isSymbolicLink()) {
        const parentReal = realPathFor(path.dirname(unresolved), workspace())
        const linkPath = path.join(parentReal, path.basename(unresolved))
        await check('delete', parentReal, 'fs_delete')

        if (realPathFor(path.dirname(unresolved), workspace()) !== parentReal) {
          return fail(`目标路径在审批期间发生变化，已拒绝删除：${rawPath}`)
        }
        const recheck = await fs.lstat(linkPath)
        if (!recheck.isSymbolicLink()) {
          return fail(`目标类型在审批期间发生变化，已拒绝删除：${rawPath}`)
        }
        await fs.unlink(linkPath)
        return ok(`已删除符号链接 ${relativeTo(workspace(), linkPath)}`)
      }

      const target = realPathFor(rawPath, workspace())
      await check('delete', target, 'fs_delete')
      if (realPathFor(rawPath, workspace()) !== target) {
        return fail(`目标路径在审批期间发生变化，已拒绝删除：${rawPath}`)
      }

      let stat: Awaited<ReturnType<typeof fs.lstat>>
      try {
        stat = await fs.lstat(target)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fail(`路径不存在：${target}`)
        throw error
      }
      if (stat.isSymbolicLink()) {
        return fail(`目标类型在审批期间发生变化，已拒绝删除：${rawPath}`)
      }
      if (stat.isDirectory() && !args.recursive) {
        const entries = await fs.readdir(target)
        if (entries.length > 0) return fail('目录非空，需设置 recursive=true')
      }

      if (args.permanent) {
        await fs.rm(target, { recursive: Boolean(args.recursive), force: true })
        return ok(`已永久删除 ${relativeTo(workspace(), target)}`)
      }

      const trash = await moveToTrashAsync(target)
      return ok(`已移入回收站：${trash}`)
    }
  )
}
