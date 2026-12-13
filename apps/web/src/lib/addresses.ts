import { useI18n } from '@/composables/useI18n'
import type { RuntimeStatus } from '@/types'

/**
 * 一个出口能拿到的两种地址。
 *
 * - `local`：中心自己监听的地址，只有本机能连，永远可用（出口没停用时）。
 * - `relay`：中继地址。本机中继与公网隧道共用同一个入口，靠 `endpoint` 参数
 *   区分出口，所以不必为每条 MCP 单独开一条隧道。
 */
export interface EndpointAddresses {
  local: string
  relay: string
  /** `true` 表示 relay 走的是公网 origin。 */
  public: boolean
}

function trimOrigin(origin: string): string {
  return origin.replace(/\/+$/, '')
}

/**
 * 中继这条腿现在处在什么状态。
 *
 * 公网地址成立需要三件事同时为真：隧道在跑、域名已校验、**中心连上了中继**。
 * 少最后一件时域名照样能解析（Cloudflare 那边是通的），但请求到 8787 之后没有
 * 可转发的会话，客户端只会拿到 503——所以这里必须分开报，不能把「域名活着」
 * 当成「地址可用」。
 */
export type RelayState = 'public' | 'local' | 'tunnel-no-relay' | 'tunnel-stale' | 'none'

export function relayState(status: RuntimeStatus | undefined): RelayState {
  if (!status) return 'none'
  const { ingress, relay } = status
  const origin = Boolean(ingress.publicOrigin)
  if (ingress.state === 'running' && origin && ingress.mcpUrl) {
    return relay.state === 'connected' ? 'public' : 'tunnel-no-relay'
  }
  if (origin && (ingress.state === 'stale' || ingress.state === 'error')) return 'tunnel-stale'
  if (relay.state === 'connected' && relay.mcpUrl) return 'local'
  return 'none'
}

/** 中继入口：优先公网 origin，其次本机中继（它只在中心连上时才有意义）。 */
export function relayBase(status: RuntimeStatus | undefined): { url: string; public: boolean } | undefined {
  if (!status) return undefined
  const state = relayState(status)
  if (state === 'public') return { url: status.ingress.mcpUrl, public: true }
  if (state === 'local' && status.relay.mcpUrl) return { url: status.relay.mcpUrl, public: false }
  return undefined
}

/** 给界面用的一句话：为什么第二个地址没有 / 为什么它不是公网的。 */
export function relayHint(status: RuntimeStatus | undefined): string {
  const { t } = useI18n()
  switch (relayState(status)) {
    case 'public':
      return t('addresses.hint.public')
    case 'local':
      return t('addresses.hint.local')
    case 'tunnel-no-relay':
      return t('addresses.hint.tunnelNoRelay')
    case 'tunnel-stale':
      return t('addresses.hint.tunnelStale')
    default:
      return t('addresses.hint.none')
  }
}

export function addressesFor(
  status: RuntimeStatus | undefined,
  endpointId: string,
  endpointChannel?: string
): EndpointAddresses {
  const base = relayBase(status)
  let relay = ''
  if (base) {
    if (endpointChannel) {
      // 分组有独立凭证时直接用专属 channel，不暴露全局 channel，也不需要 &endpoint=。
      try {
        const origin = new URL(base.url).origin
        relay = `${origin}/mcp?channel=${encodeURIComponent(endpointChannel)}`
      } catch {
        relay = `${base.url}&endpoint=${encodeURIComponent(endpointId)}`
      }
    } else {
      relay = `${base.url}&endpoint=${encodeURIComponent(endpointId)}`
    }
  }
  // 用服务端报的监听地址，而不是页面 origin：开发态页面在 5173，代理只转 /api 与
  // /ws，/mcp 并没有转发——照原样复制出来的地址是连不上的。
  const local = trimOrigin(status?.localApi || window.location.origin)
  return {
    local: `${local}/mcp/${endpointId}`,
    relay,
    public: Boolean(base?.public)
  }
}
