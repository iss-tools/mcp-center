import { describe, expect, it } from 'vitest'
import { PluginHost, type CallContext, type CenterPlugin } from '../src/index.js'

function decisionPlugin(name: string, decision: 'allow' | 'ask' | 'deny'): CenterPlugin {
  return {
    name,
    version: '1.0.0',
    description: name,
    authorize: () => ({ decision, reason: name })
  }
}

function gatewayPlugin(name: string, decision: 'allow' | 'ask' | 'deny'): CenterPlugin {
  return {
    name,
    version: '1.0.0',
    description: name,
    intercept: () => ({ decision, reason: name })
  }
}

const call: CallContext = {
  serverId: 'github',
  serverName: 'GitHub',
  transport: 'http',
  tool: 'create_issue',
  qualifiedTool: 'github__create_issue',
  arguments: {},
  cwd: '/tmp'
}

/** 内置执行器的调用：带 operation，才轮得到只实现 authorize 的旧插件。 */
const localCall: CallContext = {
  ...call,
  serverId: 'shell',
  serverName: '命令',
  transport: 'builtin',
  tool: 'sh_run',
  qualifiedTool: 'shell__sh_run',
  operation: 'read'
}

describe('PluginHost', () => {
  it('拒绝重名插件，避免后注册的静默覆盖', () => {
    expect(() => new PluginHost([decisionPlugin('a', 'allow'), decisionPlugin('a', 'deny')])).toThrow('插件重名')
  })

  it('多插件取最严格结论：deny > ask > allow', async () => {
    const host = new PluginHost([decisionPlugin('a', 'allow'), decisionPlugin('b', 'ask'), decisionPlugin('c', 'deny')])
    const result = await host.evaluate(localCall, {})
    expect(result.decision).toBe('deny')
    expect(result.reason).toBe('c')
  })

  it('插件抛错按 deny 处理，失败关闭', async () => {
    const broken: CenterPlugin = {
      name: 'broken',
      version: '1.0.0',
      description: 'broken',
      authorize: () => {
        throw new Error('适配器超时')
      }
    }
    const result = await new PluginHost([broken]).evaluate(localCall, {})
    expect(result.decision).toBe('deny')
    expect(result.reason).toContain('适配器超时')
  })

  it('没有插件参与判定时默认放行', async () => {
    const result = await new PluginHost([]).evaluate(localCall, {})
    expect(result.decision).toBe('allow')
  })

  it('evaluate 与 intercept 是同一条路：只实现 intercept 的插件同样作用于内置调用', async () => {
    const host = new PluginHost([gatewayPlugin('gateway', 'deny')])
    expect((await host.evaluate(localCall, {})).decision).toBe('deny')
    expect((await host.intercept(call, {})).decision).toBe('deny')
  })

  it('只实现旧 authorize 钩子的插件仍能参与，但只在有 operation 时', async () => {
    const host = new PluginHost([decisionPlugin('legacy', 'deny')])
    expect((await host.intercept(localCall, {})).decision).toBe('deny')
    // 外部调用给不出 operation，旧钩子没有可判的东西，直接跳过。
    expect((await host.intercept(call, {})).decision).toBe('allow')
  })

  it('网关级判定同样取最严格结论，且能看到上游与工具名', async () => {
    const seen: string[] = []
    const host = new PluginHost([
      {
        name: 'observer',
        version: '1.0.0',
        description: 'observer',
        intercept: (ctx) => {
          seen.push(`${ctx.serverId}/${ctx.tool}`)
          return { decision: 'allow', reason: 'ok' }
        }
      },
      gatewayPlugin('gateway', 'ask')
    ])
    expect((await host.intercept(call, {})).decision).toBe('ask')
    expect(seen).toEqual(['github/create_issue'])
  })

  it('配置默认值与归一化由插件自己提供', () => {
    const plugin: CenterPlugin<{ n: number }> = {
      name: 'counter',
      version: '1.0.0',
      description: 'counter',
      config: {
        defaults: () => ({ n: 7 }),
        normalize: (raw, fallback) => ({ n: typeof raw === 'number' ? raw : fallback.n })
      }
    }
    const host = new PluginHost([plugin])
    const defaults = host.defaults({ workspace: '/tmp' })
    expect(defaults).toEqual({ counter: { n: 7 } })
    expect(host.normalize({ counter: 3 }, defaults, { workspace: '/tmp' })).toEqual({ counter: { n: 3 } })
    expect(host.normalize({}, defaults, { workspace: '/tmp' })).toEqual({ counter: { n: 7 } })
  })
})
