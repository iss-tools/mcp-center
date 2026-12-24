import { BaseWebSearchProvider } from './base.js'
import { TavilySearchProvider } from './tavily.js'
import { SearxngSearchProvider } from './searxng.js'
import { BochaSearchProvider } from './bocha.js'
import { ZhipuSearchProvider } from './zhipu.js'
import { ExaSearchProvider } from './exa.js'
import { DuckDuckGoSearchProvider } from './duckduckgo.js'
import { JinaSearchProvider } from './jina.js'
import { BaiduSearchProvider } from './baidu.js'
import { BingSearchProvider } from './bing.js'
import { GoogleSearchProvider } from './google.js'
import type { WebSearchProviderConfig } from '../types.js'
import type { ApiKeyRotationState } from '../rotation.js'

export * from './base.js'
export * from './tavily.js'
export * from './searxng.js'
export * from './bocha.js'
export * from './zhipu.js'
export * from './exa.js'
export * from './duckduckgo.js'
export * from './jina.js'
export * from './baidu.js'
export * from './bing.js'
export * from './google.js'

export type WebSearchProviderConstructor = new (
  config: WebSearchProviderConfig,
  rotationState?: ApiKeyRotationState
) => BaseWebSearchProvider

export const BUILTIN_SEARCH_PROVIDERS: Record<string, WebSearchProviderConstructor> = {
  duckduckgo: DuckDuckGoSearchProvider,
  baidu: BaiduSearchProvider,
  bing: BingSearchProvider,
  google: GoogleSearchProvider,
  tavily: TavilySearchProvider,
  searxng: SearxngSearchProvider,
  jina: JinaSearchProvider,
  bocha: BochaSearchProvider,
  zhipu: ZhipuSearchProvider,
  exa: ExaSearchProvider,
  'exa-mcp': ExaSearchProvider
}

/**
 * 创建搜索引擎 Provider 实例
 */
export function createWebSearchProvider(
  config: WebSearchProviderConfig,
  rotationState?: ApiKeyRotationState,
  customRegistry?: Record<string, WebSearchProviderConstructor>
): BaseWebSearchProvider {
  const ProviderClass = customRegistry?.[config.id] || BUILTIN_SEARCH_PROVIDERS[config.id]

  if (!ProviderClass) {
    throw new Error(`[WebSearch] Unsupported search provider: "${config.id}"`)
  }

  return new ProviderClass(config, rotationState)
}
