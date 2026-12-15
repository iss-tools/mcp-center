import crypto from 'node:crypto'
import type { AuditStore, CommandStore, ConfigStore, LogInput } from '@iss-ai/mcp-center-core'
import type { CommandRecord } from '@iss-ai/mcp-center-mcp-kit'
import type { AppConfig, LogEntry } from '@iss-ai/mcp-center-shared'

/** 类型辅助函数：定义自定义配置持久化适配器（DB / Redis / 远程配置中心等）。 */
export function defineConfigStore(store: ConfigStore): ConfigStore {
  return store
}

/** 类型辅助函数：定义自定义审计日志持久化适配器。 */
export function defineAuditStore(store: AuditStore): AuditStore {
  return store
}

/** 类型辅助函数：定义自定义命令历史持久化适配器。 */
export function defineCommandStore(store: CommandStore): CommandStore {
  return store
}

export interface MemoryConfigStore extends ConfigStore {
  snapshot: () => AppConfig | null
}

/** 内存配置存储实现：适合嵌入测试、无状态容器或由宿主自行托管持久化的场景。 */
export function createMemoryConfigStore(initial: Partial<AppConfig> | null = null): MemoryConfigStore {
  let current: AppConfig | Partial<AppConfig> | null = initial ? structuredClone(initial) : null
  return {
    location: 'memory://config',
    load: () => (current ? structuredClone(current) : null),
    save: (config) => {
      current = structuredClone(config)
    },
    snapshot: () => (current ? (structuredClone(current) as AppConfig) : null)
  }
}

/** 内存审计日志存储实现：不写磁盘，支持实时订阅与上限裁剪。 */
export function createMemoryAuditStore(maxEntries = 800): AuditStore {
  const entries: LogEntry[] = []
  const listeners = new Set<(entry: LogEntry) => void>()

  return {
    log(input: LogInput): LogEntry {
      const entry: LogEntry = {
        ...input,
        id: crypto.randomUUID(),
        time: input.time ?? new Date().toISOString()
      }
      entries.push(entry)
      if (entries.length > maxEntries) {
        entries.splice(0, entries.length - maxEntries)
      }
      for (const listener of listeners) {
        try {
          listener(entry)
        } catch {
          // ignore listener errors
        }
      }
      return entry
    },
    recent(limit = 200): LogEntry[] {
      return entries.slice(-Math.max(1, Math.min(limit, maxEntries))).reverse()
    },
    clear(): void {
      entries.length = 0
    },
    onLog(listener: (entry: LogEntry) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

/** 内存命令执行历史存储实现：按日期索引、不写磁盘。 */
export function createMemoryCommandStore(maxRecords = 2_000): CommandStore {
  const records: CommandRecord[] = []

  return {
    record(entry: CommandRecord): void {
      const idx = records.findIndex((item) => item.id === entry.id)
      if (idx >= 0) {
        records[idx] = entry
      } else {
        records.push(entry)
        if (records.length > maxRecords) {
          records.splice(0, records.length - maxRecords)
        }
      }
    },
    dates(): string[] {
      const set = new Set<string>()
      for (const item of records) {
        const day = item.time.slice(0, 10)
        if (/^\d{4}-\d{2}-\d{2}$/.test(day)) set.add(day)
      }
      return [...set].sort().reverse()
    },
    list(options?: { date?: string; limit?: number }): CommandRecord[] {
      const limit = Math.max(1, Math.min(options?.limit ?? 200, maxRecords))
      const targetDate = options?.date?.trim()
      const filtered = targetDate ? records.filter((item) => item.time.slice(0, 10) === targetDate) : records
      return filtered.slice(-limit).reverse()
    }
  }
}
