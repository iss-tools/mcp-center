/**
 * API Key 多密钥轮询管理器 (无环境依赖、内存安全)
 */
export class ApiKeyRotationState {
  private readonly indexes = new Map<string, number>()

  /**
   * 从给定的单密钥或多密钥数组中轮询选择当前调用的 Key
   */
  resolveKey(providerId: string, keys: string | string[] | undefined): string | undefined {
    if (!keys) return undefined
    const list = (Array.isArray(keys) ? keys : [keys]).map((k) => k.trim()).filter(Boolean)

    if (list.length === 0) return undefined
    if (list.length === 1) return list[0]

    const current = this.indexes.get(providerId) ?? 0
    const selected = list[current % list.length]
    this.indexes.set(providerId, (current + 1) % list.length)
    return selected
  }

  /**
   * 清除轮转状态缓存
   */
  clear(): void {
    this.indexes.clear()
  }
}
