import type { ServerEntry } from '@iss-ai/mcp-center-shared'
import { parseServerInput } from './normalize.js'

/**
 * 上游注册表：唯一持有「注册了哪些 MCP」的地方。
 *
 * 只做三件事：校验输入、维护顺序、变更后回调持久化。连接与发现不在这里，
 * 注册表永远可以在上游不可用时正常读写。
 */
export class ServerRegistry {
  private entries: ServerEntry[]

  constructor(
    entries: ServerEntry[],
    private readonly onChange: (entries: ServerEntry[]) => void
  ) {
    this.entries = [...entries]
  }

  list(): ServerEntry[] {
    return [...this.entries]
  }

  get(id: string): ServerEntry | undefined {
    return this.entries.find((entry) => entry.id === id)
  }

  /** 对外暴露且启用的上游，目录只由它们组成。 */
  exposed(): ServerEntry[] {
    return this.entries.filter((entry) => entry.enabled && entry.expose)
  }

  add(raw: unknown): ServerEntry {
    const entry = parseServerInput(raw, { existing: this.entries })
    this.commit([...this.entries, entry])
    return entry
  }

  /**
   * 批量注册（粘贴一份 mcpServers 配置的场景）。
   *
   * 要么整批成功，要么一条都不写：部分成功会让用户对着「导入 3 条、成功 2 条」
   * 自己猜哪条没进去。逐条校验时把前面已接受的条目当 existing，保证同批重名也报错。
   */
  addMany(raws: unknown[]): ServerEntry[] {
    const accepted: ServerEntry[] = []
    const pending = [...this.entries]
    for (const raw of raws) {
      const entry = parseServerInput(raw, { existing: pending })
      accepted.push(entry)
      pending.push(entry)
    }
    if (accepted.length === 0) throw new Error('没有可注册的 MCP')
    this.commit([...this.entries, ...accepted])
    return accepted
  }

  update(id: string, patch: unknown): ServerEntry {
    const previous = this.get(id)
    if (!previous) throw new Error(`MCP 不存在：${id}`)
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('更新内容必须是对象')
    }
    const next = parseServerInput({ ...patch, id }, { existing: this.entries, previous })
    this.commit(this.entries.map((entry) => (entry.id === id ? next : entry)))
    return next
  }

  remove(id: string): ServerEntry {
    const previous = this.get(id)
    if (!previous) throw new Error(`MCP 不存在：${id}`)
    this.commit(this.entries.filter((entry) => entry.id !== id))
    return previous
  }

  /** 配置整体替换（控制台改配置 / 迁移）时使用，不再逐条校验。 */
  replaceAll(entries: ServerEntry[]): void {
    this.entries = [...entries]
  }

  private commit(next: ServerEntry[]): void {
    this.entries = next
    this.onChange([...next])
  }
}
