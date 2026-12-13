import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ApprovalWatcher, type ApprovalChangeEvent } from '../src/approval-watcher.js'
import { defaultDesktopPrefs, loadDesktopPrefs, normalizeDesktopPrefs, saveDesktopPrefs } from '../src/prefs.js'

class FakeWebSocket extends EventEmitter {
  static instances: FakeWebSocket[] = []
  readonly url: string
  closed = false

  constructor(url: string) {
    super()
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.on(type, listener)
  }

  emitMessage(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.emit('close', {})
  }
}

describe('desktop prefs & approval watcher', () => {
  const originalWebSocket = globalThis.WebSocket

  afterEach(() => {
    FakeWebSocket.instances = []
    globalThis.WebSocket = originalWebSocket
  })

  it('defaults minimizeToTray and approvalPopup to true across platforms', () => {
    const defaults = defaultDesktopPrefs()
    expect(defaults).toEqual({
      minimizeToTray: true,
      launchAtLogin: false,
      approvalPopup: true
    })

    const normalized = normalizeDesktopPrefs({
      minimizeToTray: false,
      launchAtLogin: true,
      approvalPopup: false,
      windowBounds: { x: 100, y: 80, width: 1400, height: 900 }
    })
    expect(normalized).toEqual({
      minimizeToTray: false,
      launchAtLogin: true,
      approvalPopup: false,
      windowBounds: { x: 100, y: 80, width: 1400, height: 900 }
    })

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-desktop-prefs-'))
    try {
      const file = path.join(tmpDir, 'prefs.json')
      saveDesktopPrefs(file, normalized)
      expect(loadDesktopPrefs(file)).toEqual(normalized)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('tracks snapshot, new approval, and approval-resolved events over WS', () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    const events: ApprovalChangeEvent[] = []
    const watcher = new ApprovalWatcher({
      origin: 'http://127.0.0.1:8899',
      onChange: (event) => events.push(event),
      reconnectDelayMs: 60_000
    })

    watcher.start()
    expect(FakeWebSocket.instances).toHaveLength(1)
    expect(FakeWebSocket.instances[0]?.url).toBe('ws://127.0.0.1:8899/ws')

    const ws = FakeWebSocket.instances[0]!
    ws.emitMessage({ type: 'snapshot', data: { approvals: [] } })
    expect(events.at(-1)).toEqual({ count: 0, ids: [], isNew: false, latest: undefined })

    ws.emitMessage({
      type: 'approval',
      data: { id: 'req-1', tool: 'shell__sh_run', command: 'rm -rf dist' }
    })
    expect(events.at(-1)).toEqual({
      count: 1,
      ids: ['req-1'],
      isNew: true,
      latest: { id: 'req-1', tool: 'shell__sh_run', command: 'rm -rf dist' }
    })

    ws.emitMessage({ type: 'approval-resolved', data: { id: 'req-1' } })
    expect(events.at(-1)).toEqual({ count: 0, ids: [], isNew: false, latest: undefined })

    watcher.stop()
    expect(ws.closed).toBe(true)
  })
})
