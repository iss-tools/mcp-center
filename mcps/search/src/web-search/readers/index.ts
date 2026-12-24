import type { HtmlContentParser, WebSearchProviderConfig } from '../types.js'
import type { ApiKeyRotationState } from '../rotation.js'
import { BaseWebReader } from './base.js'
import { DirectReader } from './direct.js'
import { JinaReader } from './jina.js'

export * from './base.js'
export * from './direct.js'
export * from './jina.js'
export * from './htmlParser.js'

/**
 * 网页正文抓取 Reader 工厂函数
 */
export function createWebReader(
  config: WebSearchProviderConfig,
  rotationState?: ApiKeyRotationState,
  customParser?: HtmlContentParser
): BaseWebReader {
  switch (config.id) {
    case 'jina':
      return new JinaReader(config, rotationState)
    case 'fetch':
    case 'direct':
    default:
      return new DirectReader(config, customParser)
  }
}
