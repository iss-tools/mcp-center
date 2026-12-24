import type { WebSearchProviderConfig, WebSearchExecutionConfig, WebSearchResponse } from '../types.js'
import type { ApiKeyRotationState } from '../rotation.js'

/**
 * 搜索引擎 Provider 基类抽象
 */
export abstract class BaseWebSearchProvider {
  constructor(
    public readonly config: WebSearchProviderConfig,
    protected readonly rotationState?: ApiKeyRotationState
  ) {}

  /**
   * 解析当前执行所使用的 API Key (若有多 Key 则执行轮询)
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
   * 解析基础请求 URL
   */
  protected resolveApiUrl(defaultBase: string, endpointPath: string = ''): string {
    const rawBase = (this.config.apiHost || defaultBase).trim().replace(/\/+$/, '')
    const cleanPath = endpointPath ? `/${endpointPath.replace(/^\/+/, '')}` : ''
    return `${rawBase}${cleanPath}`
  }

  /**
   * 执行网页检索
   *
   * @param query 搜索关键词
   * @param execConfig 执行选项 (如 maxResults, timeoutMs 等)
   * @param signal 可选 AbortSignal 用于中止请求
   */
  abstract search(query: string, execConfig: WebSearchExecutionConfig, signal?: AbortSignal): Promise<WebSearchResponse>
}
