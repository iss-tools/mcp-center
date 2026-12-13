import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { resolveRealPath, resolveUserPath } from '@iss-ai/mcp-center-plugin-sdk'
import { centerHome, isInside } from '@iss-ai/mcp-center-shared'

const DEFAULT_TRASH_RETENTION_DAYS = 14
const DAY_MS = 24 * 60 * 60 * 1000

function parseRetentionDays(envKey: string, fallback: number): number {
  const raw = process.env[envKey]?.trim()
  if (!raw) return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 0) return fallback
  return Math.floor(parsed)
}

/** 解析用户输入路径：`~` 展开、相对路径按 cwd 解析；实现与策略插件共用一份。 */
export function resolvePath(input: string, cwd: string): string {
  if (!input || !input.trim()) return cwd
  return resolveUserPath(input, cwd)
}

/**
 * 解析出最深的已存在祖先再接回缺失尾段，避免符号链接把授权范围骗过去。
 * 与 policy-guard 用的是同一份实现，避免两处判定漂移。
 */
export function realPathFor(input: string, cwd: string): string {
  return resolveRealPath(input, cwd)
}

function allocateTrashPath(target: string): { trashDir: string; destination: string } {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  // 同一毫秒删两个同名文件（例如两个仓库的 package.json）会撞目录，
  // 加随机后缀保证每次删除都是独立条目。
  const unique = `${stamp}-${Math.random().toString(36).slice(2, 8)}`
  const trashDir = path.join(centerHome(), 'trash', unique)

  const resolvedTarget = resolveRealPath(target)
  const resolvedTrashDir = resolveRealPath(trashDir)
  if (isInside(resolvedTarget, resolvedTrashDir) || isInside(resolveUserPath(target, process.cwd()), trashDir)) {
    throw new Error(`禁止将回收站的祖先目录移入回收站：${target}`)
  }

  return { trashDir, destination: path.join(trashDir, path.basename(target)) }
}

export function moveToTrash(target: string): string {
  const { trashDir, destination } = allocateTrashPath(target)
  fs.mkdirSync(trashDir, { recursive: true, mode: 0o700 })
  try {
    fs.renameSync(target, destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      try {
        fs.rmSync(trashDir, { recursive: true, force: true })
      } catch {
        // best effort
      }
      throw error
    }
    fs.cpSync(target, destination, { recursive: true, verbatimSymlinks: true })
    fs.rmSync(target, { recursive: true, force: true })
  }
  return destination
}

export async function moveToTrashAsync(target: string): Promise<string> {
  const { trashDir, destination } = allocateTrashPath(target)
  await fsp.mkdir(trashDir, { recursive: true, mode: 0o700 })
  try {
    await fsp.rename(target, destination)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
      await fsp.rm(trashDir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    await fsp.cp(target, destination, { recursive: true, verbatimSymlinks: true })
    await fsp.rm(target, { recursive: true, force: true })
  }
  return destination
}

/**
 * 清理超出保留天数的回收站条目（按条目修改时间判断）。
 * 保留天数设为 0 时跳过清理；清理失败静默忽略。
 */
export function pruneExpiredTrash(
  trashRoot = path.join(centerHome(), 'trash'),
  retentionDays = parseRetentionDays('MCP_CENTER_TRASH_RETENTION_DAYS', DEFAULT_TRASH_RETENTION_DAYS),
  nowMs = Date.now()
): number {
  if (retentionDays <= 0 || !fs.existsSync(trashRoot)) return 0
  const cutoffMs = nowMs - retentionDays * DAY_MS
  let removed = 0
  try {
    for (const name of fs.readdirSync(trashRoot)) {
      const entryPath = path.join(trashRoot, name)
      try {
        const stat = fs.lstatSync(entryPath)
        if (stat.mtimeMs >= cutoffMs) continue
        fs.rmSync(entryPath, { recursive: true, force: true })
        removed += 1
      } catch {
        // best effort
      }
    }
  } catch {
    // best effort
  }
  return removed
}

export function relativeTo(root: string, target: string): string {
  const relative = path.relative(root, target)
  return relative === '' ? '.' : relative
}
