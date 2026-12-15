import { DEFAULT_API_ENDPOINTS, type CenterRealtimeClient, type CenterRealtimeEvent } from '@iss-ai/mcp-center-shared'

export interface WebSocketRealtimeOptions {
  /** WebSocket 地址或动态解析函数。 */
  url?: string | (() => string)
  /** 断线重连间隔（ms），默认 2000ms。 */
  reconnectDelayMs?: number
}

export function resolveWebSocketUrl(
  baseUrl?: string,
  explicitWsUrl?: string,
  wsPath = DEFAULT_API_ENDPOINTS.ws
): string {
  if (explicitWsUrl?.trim()) return explicitWsUrl.trim()
  const normalizedPath = wsPath.startsWith('/') ? wsPath : `/${wsPath}`
  const base = (baseUrl ?? '').trim().replace(/\/+$/, '')
  if (base) {
    if (/^https?:\/\//i.test(base)) {
      return `${base.replace(/^http/i, 'ws')}${normalizedPath}`
    }
    if (typeof location !== 'undefined') {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      const prefix = base.startsWith('/') ? base : `/${base}`
      return `${proto}//${location.host}${prefix}${normalizedPath}`
    }
    return `${base}${normalizedPath}`
  }
  if (typeof location !== 'undefined') {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${proto}//${location.host}${normalizedPath}`
  }
  return `ws://localhost:8899${normalizedPath}`
}

/** 默认 WebSocket 实时事件客户端，实现 CenterRealtimeClient 契约。 */
export function createWebSocketRealtimeClient(
  urlOrOptions: string | (() => string) | WebSocketRealtimeOptions,
  maybeOptions: Omit<WebSocketRealtimeOptions, 'url'> = {}
): CenterRealtimeClient {
  const resolveUrl: () => string =
    typeof urlOrOptions === 'function'
      ? urlOrOptions
      : typeof urlOrOptions === 'string'
        ? () => urlOrOptions
        : typeof urlOrOptions.url === 'function'
          ? urlOrOptions.url
          : () => urlOrOptions.url as string

  const reconnectDelayMs =
    (typeof urlOrOptions === 'object' ? urlOrOptions.reconnectDelayMs : undefined) ??
    maybeOptions.reconnectDelayMs ??
    2000

  const messageListeners = new Set<(event: CenterRealtimeEvent) => void>()
  const statusListeners = new Set<(connected: boolean) => void>()

  let socket: WebSocket | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let active = false

  function notifyStatus(connected: boolean): void {
    for (const listener of statusListeners) {
      try {
        listener(connected)
      } catch {
        // ignore listener failures
      }
    }
  }

  function clearReconnect(): void {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer)
      reconnectTimer = undefined
    }
  }

  function openSocket(): void {
    if (!active || typeof WebSocket === 'undefined') return
    clearReconnect()
    if (socket) {
      wsCleanup(socket)
      socket = null
    }

    let nextSocket: WebSocket
    try {
      nextSocket = new WebSocket(resolveUrl())
    } catch {
      notifyStatus(false)
      scheduleReconnect()
      return
    }
    socket = nextSocket

    nextSocket.onopen = () => {
      if (socket !== nextSocket) return
      notifyStatus(true)
    }

    nextSocket.onmessage = (event) => {
      if (socket !== nextSocket) return
      let message: CenterRealtimeEvent
      try {
        message = JSON.parse(String(event.data)) as CenterRealtimeEvent
      } catch {
        return
      }
      if (!message || typeof message.type !== 'string') return
      for (const listener of messageListeners) {
        try {
          listener(message)
        } catch {
          // ignore listener failures
        }
      }
    }

    nextSocket.onclose = () => {
      if (socket !== nextSocket) return
      socket = null
      notifyStatus(false)
      scheduleReconnect()
    }

    nextSocket.onerror = () => {
      if (socket !== nextSocket) return
      notifyStatus(false)
    }
  }

  function scheduleReconnect(): void {
    if (!active) return
    clearReconnect()
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      openSocket()
    }, reconnectDelayMs)
  }

  function wsCleanup(target: WebSocket): void {
    target.onclose = null
    target.onerror = null
    target.onmessage = null
    target.onopen = null
    try {
      target.close()
    } catch {
      // ignore
    }
  }

  return {
    connect() {
      if (active) return
      active = true
      openSocket()
    },
    disconnect() {
      active = false
      clearReconnect()
      notifyStatus(false)
      if (socket) {
        wsCleanup(socket)
        socket = null
      }
    },
    onMessage(listener) {
      messageListeners.add(listener)
      return () => messageListeners.delete(listener)
    },
    onStatusChange(listener) {
      statusListeners.add(listener)
      return () => statusListeners.delete(listener)
    }
  }
}
