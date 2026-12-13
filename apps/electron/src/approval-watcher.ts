export interface ApprovalSummary {
  id: string
  tool?: string
  command?: string
  targetPath?: string
  reason?: string
}

export interface ApprovalChangeEvent {
  count: number
  ids: string[]
  isNew: boolean
  latest?: ApprovalSummary
}

interface WsEventMessage {
  type?: string
  data?: unknown
}

export interface ApprovalWatcherOptions {
  origin: string
  onChange: (event: ApprovalChangeEvent) => void
  reconnectDelayMs?: number
}

/**
 * 在 Electron 主进程直接订阅本地控制台 `/ws`，独立于主窗口生命周期：
 * 即使主窗口被隐藏到托盘、最小化或关闭，也能实时更新 Dock 角标并在桌面右下角弹出悬浮审批窗。
 */
export class ApprovalWatcher {
  private readonly wsUrl: string
  private readonly onChange: (event: ApprovalChangeEvent) => void
  private readonly reconnectDelayMs: number
  private socket: WebSocket | null = null
  private reconnectTimer: NodeJS.Timeout | undefined
  private stopped = false
  private readonly pending = new Map<string, ApprovalSummary>()

  constructor(options: ApprovalWatcherOptions) {
    const parsed = new URL(options.origin)
    parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:'
    parsed.pathname = '/ws'
    parsed.search = ''
    this.wsUrl = parsed.toString()
    this.onChange = options.onChange
    this.reconnectDelayMs = options.reconnectDelayMs ?? 2_000
  }

  start(): void {
    if (this.stopped) return
    this.connect()
  }

  stop(): void {
    this.stopped = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
    const current = this.socket
    this.socket = null
    if (current) {
      try {
        current.close()
      } catch {
        // ignore close error
      }
    }
    this.pending.clear()
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      if (!this.stopped) this.connect()
    }, this.reconnectDelayMs)
  }

  private connect(): void {
    if (this.stopped || typeof globalThis.WebSocket !== 'function') return
    let ws: WebSocket
    try {
      ws = new globalThis.WebSocket(this.wsUrl)
    } catch {
      this.scheduleReconnect()
      return
    }
    this.socket = ws

    ws.addEventListener('message', (event) => {
      if (this.socket !== ws || this.stopped) return
      const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '')
      this.handleRawMessage(raw)
    })

    ws.addEventListener('close', () => {
      if (this.socket !== ws) return
      this.socket = null
      this.scheduleReconnect()
    })

    ws.addEventListener('error', () => {
      if (this.socket !== ws) return
      try {
        ws.close()
      } catch {
        // ignore
      }
    })
  }

  private handleRawMessage(raw: string): void {
    let parsed: WsEventMessage
    try {
      parsed = JSON.parse(raw) as WsEventMessage
    } catch {
      return
    }

    if (parsed.type === 'snapshot' && parsed.data && typeof parsed.data === 'object') {
      const approvals = (parsed.data as { approvals?: unknown }).approvals
      if (!Array.isArray(approvals)) return
      const previousIds = new Set(this.pending.keys())
      this.pending.clear()
      let latestNew: ApprovalSummary | undefined
      for (const item of approvals) {
        if (!item || typeof item !== 'object') continue
        const rec = item as ApprovalSummary
        if (typeof rec.id !== 'string' || !rec.id) continue
        this.pending.set(rec.id, rec)
        if (!previousIds.has(rec.id) && !latestNew) latestNew = rec
      }
      this.emitChange(Boolean(latestNew), latestNew)
      return
    }

    if (parsed.type === 'approval' && parsed.data && typeof parsed.data === 'object') {
      const rec = parsed.data as ApprovalSummary
      if (typeof rec.id !== 'string' || !rec.id) return
      const isNew = !this.pending.has(rec.id)
      this.pending.set(rec.id, rec)
      this.emitChange(isNew, rec)
      return
    }

    if (parsed.type === 'approval-resolved' && parsed.data && typeof parsed.data === 'object') {
      const rec = parsed.data as ApprovalSummary
      if (typeof rec.id !== 'string' || !rec.id) return
      if (this.pending.delete(rec.id)) {
        this.emitChange(false)
      }
    }
  }

  private emitChange(isNew: boolean, latest?: ApprovalSummary): void {
    this.onChange({
      count: this.pending.size,
      ids: [...this.pending.keys()],
      isNew,
      latest
    })
  }
}
