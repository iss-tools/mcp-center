/**
 * fetch() that honours the system proxy.
 *
 * Node's built-in fetch ignores HTTP(S)_PROXY, which makes every public probe
 * fail with ECONNRESET on a machine that can only reach the internet through a
 * local proxy (Clash / Surge / company proxy). EnvHttpProxyAgent reads
 * http_proxy / https_proxy / no_proxy, so loopback stays direct while public
 * hosts go through the proxy.
 */

import { EnvHttpProxyAgent, fetch as undiciFetch, type Dispatcher } from 'undici'

export interface SimpleResponse {
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
}

/** Deliberately minimal: probes and JSON-RPC posts never need streaming bodies. */
export interface ProxyFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: AbortSignal
}

let dispatcher: Dispatcher | undefined
let resolved = false

const HTTP_PROXY_SCHEME = /^https?:\/\//i

function pickEnv(keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key]
    if (value && value.trim()) return value.trim()
  }
  return undefined
}

function pickHttpProxy(keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = process.env[key]?.trim()
    if (value && HTTP_PROXY_SCHEME.test(value)) return value
  }
  return undefined
}

/** 供测试清理缓存的代理分发器。 */
export function resetProxyCache(): void {
  dispatcher = undefined
  resolved = false
}

export function outboundDispatcher(): Dispatcher | undefined {
  if (resolved) return dispatcher
  resolved = true

  const httpProxy = pickHttpProxy(['http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY'])
  const httpsProxy = pickHttpProxy(['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'])
  if (!httpProxy && !httpsProxy) return undefined

  try {
    dispatcher = new EnvHttpProxyAgent({
      httpProxy,
      httpsProxy,
      noProxy: pickEnv(['no_proxy', 'NO_PROXY']) ?? '127.0.0.1,localhost,::1'
    })
  } catch {
    dispatcher = undefined
  }
  return dispatcher
}

export function usingProxy(): boolean {
  return outboundDispatcher() !== undefined
}

export async function proxyFetch(url: string, init: ProxyFetchInit = {}): Promise<SimpleResponse> {
  const dispatcher = outboundDispatcher()
  if (!dispatcher) return fetch(url, init as RequestInit) as unknown as SimpleResponse
  return (await undiciFetch(url, { ...init, dispatcher })) as unknown as SimpleResponse
}
