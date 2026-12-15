import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { LogEntry } from '@iss-ai/mcp-center-shared'
import { centerHome } from '@iss-ai/mcp-center-shared/node'

const MAX_ENTRIES = 800
const MAX_PERSISTED_PER_DAY = 5_000
const DEFAULT_FLUSH_DELAY_MS = 500
const DEFAULT_LOG_RETENTION_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const LOG_FILE_PATTERN = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/

export type LogInput = Omit<LogEntry, 'id' | 'time'> & { time?: string }

/** 审计日志持久化与实时订阅契约，供自定义存储实现（如数据库/内存/远程日志系统）注入。 */
export interface AuditStore {
  log: (input: LogInput) => LogEntry
  recent: (limit?: number) => LogEntry[]
  clear: () => void
  onLog: (listener: (entry: LogEntry) => void) => () => void
  prune?: (retentionDays?: number) => number
  hydrate?: (maxEntries?: number) => number
  flush?: () => void
}

export interface AuditLoggerOptions {
  /** 异步防抖落盘间隔（ms），默认 500ms；传 0 表示每次同步立即落盘。 */
  flushDelayMs?: number
}

function parseRetentionDays(envKey: string, fallback: number): number {
  const raw = process.env[envKey]?.trim()
  if (!raw) return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 0) return fallback
  return Math.floor(parsed)
}

function readLogFile(file: string): LogEntry[] {
  if (!fs.existsSync(file)) return []
  try {
    const text = fs.readFileSync(file, 'utf8').trim()
    if (!text) return []
    const entries: LogEntry[] = []
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        entries.push(JSON.parse(line) as LogEntry)
      } catch {
        // 忽略损坏单行
      }
    }
    return entries
  } catch {
    return []
  }
}

function formatNdjson(entries: LogEntry[]): string {
  if (entries.length === 0) return ''
  return `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`
}

function countLinesSync(file: string): number {
  if (!fs.existsSync(file)) return 0
  try {
    const text = fs.readFileSync(file, 'utf8')
    if (!text) return 0
    let count = 0
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) count += 1
    }
    if (!text.endsWith('\n')) count += 1
    return count
  } catch {
    return 0
  }
}

function writeTextAtomicSync(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600 })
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

async function writeTextAtomicAsync(file: string, content: string, isCurrent: () => boolean): Promise<boolean> {
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    await fsp.writeFile(tmp, content, { mode: 0o600 })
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

/**
 * 清理超出保留天数的按天审计日志（匹配 `audit-YYYY-MM-DD.jsonl`）。
 * 保留天数设为 0 时跳过清理；清理失败静默忽略，不影响主流程。
 */
export function pruneExpiredLogs(
  logDir = path.join(centerHome(), 'logs'),
  retentionDays = parseRetentionDays('MCP_CENTER_LOG_RETENTION_DAYS', DEFAULT_LOG_RETENTION_DAYS),
  nowMs = Date.now()
): number {
  if (retentionDays <= 0 || !fs.existsSync(logDir)) return 0
  const cutoffMs = nowMs - retentionDays * DAY_MS
  let removed = 0
  try {
    for (const name of fs.readdirSync(logDir)) {
      const match = LOG_FILE_PATTERN.exec(name)
      if (!match) continue
      const dayMs = Date.parse(`${match[1]}T00:00:00.000Z`)
      if (!Number.isFinite(dayMs) || dayMs >= cutoffMs) continue
      try {
        fs.rmSync(path.join(logDir, name), { force: true })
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
 * 审计日志：按日期以 NDJSON 追加落盘（`<MCP_CENTER_HOME>/logs/audit-YYYY-MM-DD.jsonl`），
 * 并在内存里缓存最近 800 条供控制台实时展示；落盘采用异步防抖批量追加以避免阻塞事件循环，
 * 退出前通过 `flush()` 确保未落盘数据写入磁盘。
 */
export class AuditLogger implements AuditStore {
  private entries: LogEntry[] = []
  private listeners = new Set<(entry: LogEntry) => void>()
  private logDir: string
  private readonly flushDelayMs: number
  private pendingByDay = new Map<string, LogEntry[]>()
  private dayLineCounts = new Map<string, number>()
  private dayGenerations = new Map<string, number>()
  private flushTimer?: ReturnType<typeof setTimeout>
  private flushing = false

  constructor(logDir = path.join(centerHome(), 'logs'), options?: AuditLoggerOptions) {
    this.logDir = logDir
    this.flushDelayMs = options?.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS
  }

  prune(retentionDays?: number): number {
    this.flush()
    this.dayLineCounts.clear()
    this.dayGenerations.clear()
    return pruneExpiredLogs(this.logDir, retentionDays)
  }

  /** 启动时从磁盘加载最近的按天日志（`.jsonl`），避免重启后历史记录丢失。 */
  hydrate(maxEntries = MAX_ENTRIES): number {
    if (!fs.existsSync(this.logDir)) return 0
    try {
      const files = fs
        .readdirSync(this.logDir)
        .map((name) => ({ name, day: LOG_FILE_PATTERN.exec(name)?.[1] }))
        .filter((item): item is { name: string; day: string } => Boolean(item.day))
        .sort((a, b) => (a.day === b.day ? b.name.localeCompare(a.name) : b.day.localeCompare(a.day)))

      const collected: LogEntry[] = []
      const seen = new Set(this.entries.map((entry) => entry.id))
      for (const file of files) {
        const items = readLogFile(path.join(this.logDir, file.name))
        for (let i = items.length - 1; i >= 0 && collected.length < maxEntries; i -= 1) {
          const item = items[i]
          if (!item?.id || seen.has(item.id)) continue
          seen.add(item.id)
          collected.push(item)
        }
        if (collected.length >= maxEntries) break
      }

      collected.reverse()
      this.entries = [...collected, ...this.entries].slice(-maxEntries)
      return collected.length
    } catch {
      return 0
    }
  }

  log(input: LogInput): LogEntry {
    const entry: LogEntry = {
      ...input,
      id: crypto.randomUUID(),
      time: input.time ?? new Date().toISOString()
    }

    this.entries.push(entry)
    if (this.entries.length > MAX_ENTRIES) {
      this.entries.splice(0, this.entries.length - MAX_ENTRIES)
    }

    this.enqueuePersist(entry)
    for (const listener of this.listeners) {
      try {
        listener(entry)
      } catch {
        // A broken listener must never break tool execution.
      }
    }
    return entry
  }

  recent(limit = 200): LogEntry[] {
    return this.entries.slice(-Math.max(1, Math.min(limit, MAX_ENTRIES))).reverse()
  }

  clear(): void {
    this.entries = []
  }

  onLog(listener: (entry: LogEntry) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** 同步把所有待写日志立即落盘（用于进程退出或测试断言）。 */
  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = undefined
    }
    if (this.pendingByDay.size === 0) return
    const batches = [...this.pendingByDay.entries()]
    this.pendingByDay.clear()
    for (const [day, batch] of batches) {
      if (batch.length === 0) continue
      this.bumpGeneration(day)
      const file = path.join(this.logDir, `audit-${day}.jsonl`)
      try {
        fs.mkdirSync(this.logDir, { recursive: true, mode: 0o700 })
        const currentCount = this.dayLineCounts.get(day) ?? countLinesSync(file)
        fs.appendFileSync(file, formatNdjson(batch), { mode: 0o600 })
        const nextCount = currentCount + batch.length
        if (nextCount > MAX_PERSISTED_PER_DAY) {
          const capped = readLogFile(file).slice(-MAX_PERSISTED_PER_DAY)
          writeTextAtomicSync(file, formatNdjson(capped))
          this.dayLineCounts.set(day, capped.length)
        } else {
          this.dayLineCounts.set(day, nextCount)
        }
      } catch {
        // Disk logging is best-effort; in-memory audit remains available.
      }
    }
    this.evictOldCache()
  }

  private enqueuePersist(entry: LogEntry): void {
    const day = entry.time.slice(0, 10)
    if (!DAY_PATTERN.test(day)) return
    try {
      let pending = this.pendingByDay.get(day)
      if (!pending) {
        pending = []
        this.pendingByDay.set(day, pending)
      }
      pending.push(entry)
      if (pending.length > MAX_PERSISTED_PER_DAY) {
        pending.splice(0, pending.length - MAX_PERSISTED_PER_DAY)
      }

      if (this.flushDelayMs <= 0) {
        this.flush()
        return
      }
      this.scheduleFlush()
    } catch {
      // Disk logging is best-effort; in-memory audit remains available.
    }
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
    if (this.flushing || this.pendingByDay.size === 0) return
    this.flushing = true
    try {
      await fsp.mkdir(this.logDir, { recursive: true, mode: 0o700 })
      while (this.pendingByDay.size > 0) {
        const batches = [...this.pendingByDay.entries()]
        this.pendingByDay.clear()
        for (const [day, batch] of batches) {
          if (batch.length === 0) continue
          const gen = this.generationOf(day)
          const file = path.join(this.logDir, `audit-${day}.jsonl`)
          try {
            const currentCount = this.dayLineCounts.get(day) ?? countLinesSync(file)
            await fsp.appendFile(file, formatNdjson(batch), { mode: 0o600 })
            const nextCount = currentCount + batch.length
            if (nextCount > MAX_PERSISTED_PER_DAY) {
              if (this.generationOf(day) !== gen) continue
              const capped = readLogFile(file).slice(-MAX_PERSISTED_PER_DAY)
              const committed = await writeTextAtomicAsync(
                file,
                formatNdjson(capped),
                () => this.generationOf(day) === gen
              )
              if (committed) this.dayLineCounts.set(day, capped.length)
            } else {
              this.dayLineCounts.set(day, nextCount)
            }
          } catch {
            // best effort
          }
        }
      }
      this.evictOldCache()
    } catch {
      // best effort
    } finally {
      this.flushing = false
      if (this.pendingByDay.size > 0) this.scheduleFlush()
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

  /** 跨天运行时仅保留最近 2 天行数缓存，防止长期驻留内存增长。 */
  private evictOldCache(): void {
    if (this.dayLineCounts.size <= 2) return
    const keep = new Set([...this.dayLineCounts.keys()].sort().slice(-2))
    for (const day of this.dayLineCounts.keys()) {
      if (!keep.has(day) && !this.pendingByDay.has(day)) {
        this.dayLineCounts.delete(day)
      }
    }
  }
}
