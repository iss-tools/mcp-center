import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { EditResult } from './types.js'

export const MAX_FILE_BYTES = 5 * 1024 * 1024

export function resolvePath(input: string, workspace: string): string {
  const trimmed = input.trim()
  if (!trimmed) return workspace
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2))
  }
  return path.resolve(workspace, trimmed)
}

export function relativeToWorkspace(workspace: string, target: string): string {
  const rel = path.relative(workspace, target)
  return rel === '' ? '.' : rel
}

export async function defaultMoveToTrash(target: string): Promise<string> {
  const home = process.env.MCP_CENTER_HOME?.trim() || path.join(os.homedir(), '.mcp-center')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const unique = `${stamp}-${Math.random().toString(36).slice(2, 8)}`
  const trashDir = path.join(home, 'trash', unique)
  const destination = path.join(trashDir, path.basename(target))
  await fs.mkdir(trashDir, { recursive: true, mode: 0o700 })
  try {
    await fs.rename(target, destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      await fs.rm(trashDir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    await fs.cp(target, destination, { recursive: true, verbatimSymlinks: true })
    await fs.rm(target, { recursive: true, force: true })
  }
  return destination
}

/**
 * Text replacement for `fs_edit`.
 *
 * `String.prototype.replace(pattern, replacement)` treats `$&`, `$1`, `$$`
 * inside the replacement as patterns even when `pattern` is a plain string.
 */
export function applyEdit(content: string, oldText: string, newText: string, replaceAll: boolean): EditResult {
  const count = content.split(oldText).length - 1
  if (count === 0) return { updated: content, count: 0 }
  if (count > 1 && !replaceAll) return { updated: content, count }

  if (replaceAll) {
    return { updated: content.split(oldText).join(newText), count }
  }
  // 函数式替换：返回值不做 $ 展开。
  return { updated: content.replace(oldText, () => newText), count }
}
