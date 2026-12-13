import { PluginHost, type CenterPlugin } from '@iss-ai/mcp-center-plugin-sdk'

/**
 * 配置单测用的插件替身。
 *
 * core 不认识 policy-guard，配置迁移的验证也不该依赖插件的真实实现：
 * 这里只保留「默认值 + raw 覆盖」这一层行为，用来确认默认值与迁移链路本身。
 */
const stubGuard: CenterPlugin = {
  name: 'policy-guard',
  version: '0.0.0-test',
  description: '测试替身：把 patch 原样合并到默认值上',
  config: {
    defaults: () => ({ enabled: true, defaultDecision: 'ask', roots: [], outsideRoots: 'ask' }),
    normalize: (raw, fallback) => ({
      ...(fallback as Record<string, unknown>),
      ...((raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>)
    })
  }
}

export const testHost = new PluginHost([stubGuard])
