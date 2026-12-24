import type { WebSearchProviderConfig, WebFetchExecutionConfig, WebFetchResult } from '../types.js'
import type { ApiKeyRotationState } from '../rotation.js'

/**
 * 网页正文阅读器 Provider 抽象基类
 */
export abstract class BaseWebReader {
  constructor(
    public readonly config: WebSearchProviderConfig,
    protected readonly rotationState?: ApiKeyRotationState
  ) {}

  /**
   * 解析当前执行所使用的 API Key (若有多 Key 则执行自动轮转)
   */
  protected resolveApiKey(): string | undefined {
    if (this.rotationState) {
      return this.rotationState.resolveKey(this.config.id, this.config.apiKey)
    }
    const keys = this.config.apiKey
    if (Array.isArray(keys)) return keys[0]
    return keys
  }

  /**
   * 解析目标服务请求 Base Host
   */
  protected resolveApiHost(defaultHost: string): string {
    const raw = (this.config.apiHost || defaultHost).trim().replace(/\/+$/, '')
    return raw
  }

  /**
   * 抓取单个 URL 的网页正文内容
   *
   * @param url 待抓取的目标网页 URL
   * @param execConfig 执行运行时选项 (如 cutoffLimit, timeoutMs 等)
   * @param signal 可选的中止信号
   */
  abstract readUrl(url: string, execConfig?: WebFetchExecutionConfig, signal?: AbortSignal): Promise<WebFetchResult>
}
