import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { CommandRecord } from '@iss-ai/mcp-center-mcp-kit'
import { centerHome } from '@iss-ai/mcp-center-shared/node'

const DEFAULT_RETENTION_DAYS = 30
const DEFAULT_FLUSH_DELAY_MS = 500
const DAY_MS = 24 * 60 * 60 * 1000
const COMMAND_FILE_PATTERN = /^(\d{4}-\d{2}-\d{2})\.json$/
const MAX_RECORDS_PER_DAY = 2_000

/** 命令执行历史存储契约，供自定义持久化实现（如数据库/内存）注入。 */
export interface CommandStore {
  record: (entry: CommandRecord) => void
  dates: () => string[]
  list: (options?: { date?: string; limit?: number }) => CommandRecord[]
  prune?: (retentionDays?: number) => number
  flush?: () => void
}

export interface CommandHistoryStoreOptions {
  /** 异步防抖落盘间隔（ms），默认 500ms；传 0 表示每次同步立即落盘。 */
  flushDelayMs?: number
}

function parseRetentionDays(): number {
  const raw = process.env.MCP_CENTER_COMMAND_RETENTION_DAYS?.trim() ?? process.env.MCP_CENTER_LOG_RETENTION_DAYS?.trim()
  if (!raw) return DEFAULT_RETENTION_DAYS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_RETENTION_DAYS
  return Math.floor(parsed)
}

function writeJsonAtomicSync(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 })
    fs.renameSync(tmp, file)
  } catch (error) {
    try {
      fs.unlinkSync(tmp)
    } catch {
      // ignore
    }
    throw error
  }
}

async function writeJsonAtomicAsync(file: string, data: unknown, isCurrent: () => boolean): Promise<boolean> {
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    await fsp.writeFile(tmp, `${JSON.stringify(data)}\n`, { mode: 0o600 })
    if (!isCurrent()) {
      await fsp.unlink(tmp).catch(() => undefined)
      return false
    }
    await fsp.rename(tmp, file)
    return true
  } catch (error) {
    await fsp.unlink(tmp).catch(() => undefined)
    throw error
  }
}

function readDayFile(file: string): CommandRecord[] {
  if (!fs.existsSync(file)) return []
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown
    return Array.isArray(parsed) ? (parsed as CommandRecord[]) : []
  } catch {
    return []
  }
}

/**
 * 清理超出保留天数的按天命令执行记录（`~/.mcp-center/commands/YYYY-MM-DD.json`）。
 * 保留天数设为 0 时跳过清理。
 */
export function pruneExpiredCommands(
  dir = path.join(centerHome(), 'commands'),
  retentionDays = parseRetentionDays(),
  nowMs = Date.now()
): number {
  if (retentionDays <= 0 || !fs.existsSync(dir)) return 0
  const cutoffMs = nowMs - retentionDays * DAY_MS
  let removed = 0
  try {
    for (const name of fs.readdirSync(dir)) {
      const match = COMMAND_FILE_PATTERN.exec(name)
      if (!match) continue
      const dayMs = Date.parse(`${match[1]}T00:00:00.000Z`)
      if (!Number.isFinite(dayMs) || dayMs >= cutoffMs) continue
      try {
        fs.rmSync(path.join(dir, name), { force: true })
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

/**
 * 命令执行历史存储：按日期落盘到 `<MCP_CENTER_HOME>/commands/YYYY-MM-DD.json`（标准 JSON 数组）。
 * - 前台命令执行完毕写入一条记录；
 * - 后台任务启动时写入，状态变更（完成/失败/退出码）时按 id 原地更新；
 * - 采用异步防抖批量落盘，退出前通过 `flush()` 刷盘。
 */
export class CommandHistoryStore implements CommandStore {
  private readonly dir: string
  private readonly flushDelayMs: number
  private readonly cache = new Map<string, CommandRecord[]>()
  private readonly dirtyDays = new Set<string>()
  private readonly dayGenerations = new Map<string, number>()
  private flushTimer?: ReturnType<typeof setTimeout>
  private flushing = false

  constructor(dir = path.join(centerHome(), 'commands'), options?: CommandHistoryStoreOptions) {
    this.dir = dir
    this.flushDelayMs = options?.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS
  }

  fileForDate(day: string): string {
    return path.join(this.dir, `${day}.json`)
  }

  record(entry: CommandRecord): void {
    const day = entry.time.slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return

    let list = this.cache.get(day)
    if (!list) {
      list = readDayFile(this.fileForDate(day))
      this.cache.set(day, list)
    }

    const index = list.findIndex((item) => item.id === entry.id)
    if (index >= 0) {
      list[index] = entry
    } else {
      list.push(entry)
      if (list.length > MAX_RECORDS_PER_DAY) {
        list.splice(0, list.length - MAX_RECORDS_PER_DAY)
      }
    }

    this.dirtyDays.add(day)
    if (this.flushDelayMs <= 0) {
      this.flush()
      return
    }
    this.scheduleFlush()
  }

  /** 同步把所有待写命令记录立即落盘（用于进程退出或测试断言）。 */
  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    if (this.dirtyDays.size === 0) return
    const days = [...this.dirtyDays]
    this.dirtyDays.clear()
    for (const day of days) {
      const list = this.cache.get(day)
      if (!list) continue
      this.bumpGeneration(day)
      try {
        writeJsonAtomicSync(this.fileForDate(day), list)
      } catch {
        // 落盘尽力而为，不阻塞命令执行返回
      }
    }
    this.evictOldCache()
  }

  dates(): string[] {
    const found = new Set<string>(this.dirtyDays)
    if (fs.existsSync(this.dir)) {
      try {
        for (const name of fs.readdirSync(this.dir)) {
          const day = COMMAND_FILE_PATTERN.exec(name)?.[1]
          if (day) found.add(day)
        }
      } catch {
        // best effort
      }
    }
    return [...found].sort().reverse()
  }

  list(options?: { date?: string; limit?: number }): CommandRecord[] {
    const limit = Math.max(1, Math.min(options?.limit ?? 200, 2_000))
    const targetDate = options?.date?.trim()
    if (targetDate) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) return []
      const items = this.readDay(targetDate)
      return items.slice(-limit).reverse()
    }

    const result: CommandRecord[] = []
    for (const day of this.dates()) {
      const items = this.readDay(day)
      for (let i = items.length - 1; i >= 0 && result.length < limit; i -= 1) {
        result.push(items[i])
      }
      if (result.length >= limit) break
    }
    return result
  }

  prune(retentionDays?: number): number {
    this.flush()
    this.cache.clear()
    this.dayGenerations.clear()
    return pruneExpiredCommands(this.dir, retentionDays)
  }

  private readDay(day: string): CommandRecord[] {
    const cached = this.cache.get(day)
    if (cached) return cached
    return readDayFile(this.fileForDate(day))
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      void this.flushAsync()
    }, this.flushDelayMs)
    this.flushTimer.unref?.()
  }

  private async flushAsync(): Promise<void> {
    if (this.flushing || this.dirtyDays.size === 0) return
    this.flushing = true
    try {
      while (this.dirtyDays.size > 0) {
        const days = [...this.dirtyDays]
        this.dirtyDays.clear()
        for (const day of days) {
          const list = this.cache.get(day)
          if (!list) continue
          const gen = this.generationOf(day)
          const snapshot = list.slice()
          try {
            await writeJsonAtomicAsync(this.fileForDate(day), snapshot, () => this.generationOf(day) === gen)
          } catch {
            // best effort
          }
        }
      }
      this.evictOldCache()
    } finally {
      this.flushing = false
      if (this.dirtyDays.size > 0) this.scheduleFlush()
    }
  }

  private generationOf(day: string): number {
    return this.dayGenerations.get(day) ?? 0
  }

  private bumpGeneration(day: string): number {
    const next = this.generationOf(day) + 1
    this.dayGenerations.set(day, next)
    return next
  }

  private evictOldCache(): void {
    if (this.cache.size <= 2) return
    const keep = new Set([...this.cache.keys()].sort().slice(-2))
    for (const day of this.cache.keys()) {
      if (!keep.has(day) && !this.dirtyDays.has(day)) {
        this.cache.delete(day)
      }
    }
  }
}
