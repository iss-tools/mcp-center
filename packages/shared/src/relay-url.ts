/** Helpers for turning the configured relay URL into local/remote endpoints. */

export interface RelayEndpoint {
  /** Normalised origin, e.g. http://127.0.0.1:8787 */
  origin: string
  port: number
  local: boolean
  secure: boolean
}

export function parseRelayEndpoint(relayUrl: string): RelayEndpoint {
  const fallback: RelayEndpoint = { origin: '', port: 8787, local: true, secure: false }
  const raw = (relayUrl ?? '').trim()
  const candidate = (/^https?:\/\//i.test(raw) ? raw : `http://${raw}`).replace(/\/+$/, '').replace(/\/mcp$/, '')

  try {
    const url = new URL(candidate)
    // 只写了协议（例如误填 `http://`）时构造器不会抛错，而是给出 host 为
    // `http` 的伪地址；这种输入必须挡掉，否则会被当成远端中继。
    if (!url.hostname || /^https?$/i.test(url.hostname)) return fallback
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const local = host === '127.0.0.1' || host === 'localhost' || host === '::1'
    const secure = url.protocol === 'https:'
    const port = url.port ? Number(url.port) : secure ? 443 : 80
    return { origin: url.origin, port, local, secure }
  } catch {
    return { origin: '', port: 8787, local: true, secure: false }
  }
}

/**
 * 中继的 MCP 地址。
 *
 * `endpoint` 让同一个频道的不同出口共用一个公网入口：中继把 `endpoint` 原样
 * 带进请求信封，中心按它挑对应的出口会话。不传就是默认出口。
 */
export function mcpUrlFor(origin: string, channel: string, endpoint?: string): string {
  const base = `${origin.replace(/\/+$/, '').replace(/\/mcp$/, '')}/mcp?channel=${encodeURIComponent(channel)}`
  return endpoint ? `${base}&endpoint=${encodeURIComponent(endpoint)}` : base
}

export function wsUrlFor(origin: string, channel: string): string {
  const base = origin
    .replace(/\/+$/, '')
    .replace(/\/mcp$/, '')
    .replace(/^http/i, 'ws')
  return `${base}/ws?channel=${encodeURIComponent(channel)}`
}
