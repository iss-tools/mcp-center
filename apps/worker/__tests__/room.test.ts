import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { WebSocket } from 'ws'
import { RelayRoom } from '../src/room.js'

class FakeSocket extends EventEmitter {
  readyState = 1
  bufferedAmount = 0
  terminated = false
  sent: string[] = []

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
  }

  terminate(): void {
    this.terminated = true
    this.readyState = 3
  }
}

describe('RelayRoom', () => {
  it('旧连接异步 close 不会误杀新连接上的在途请求', async () => {
    const room = new RelayRoom('channel-12345678')
    const oldSocket = new FakeSocket()
    const newSocket = new FakeSocket()

    room.attach(oldSocket as unknown as WebSocket, '/ws-a')
    // 替换为新连接（此时 oldSocket 还未触发 close 事件）
    room.attach(newSocket as unknown as WebSocket, '/ws-b')

    const pending = room.forward({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(room.pendingCount).toBe(1)

    // 模拟旧连接异步触发 close
    oldSocket.emit('close')

    // 新连接依然在线且在途请求未被误杀
    expect(room.connected).toBe(true)
    expect(room.pendingCount).toBe(1)

    // 从新连接返回响应，请求应正常完成
    const reqFrame = JSON.parse(newSocket.sent[1]!) as { rid: string }
    newSocket.emit(
      'message',
      JSON.stringify({
        type: 'response',
        rid: reqFrame.rid,
        payload: { jsonrpc: '2.0', id: 1, result: { tools: [] } }
      })
    )

    const result = await pending
    expect(result.status).toBe(200)
    expect(result.body).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } })
    room.close()
  })

  it('单房间并发超过上限时返回 429', async () => {
    const room = new RelayRoom('channel-overflow1')
    const socket = new FakeSocket()
    room.attach(socket as unknown as WebSocket, '/ws')

    const inflight: Promise<{ status: number; body?: unknown }>[] = []
    for (let i = 0; i < 200; i += 1) {
      inflight.push(room.forward({ jsonrpc: '2.0', id: i, method: 'ping' }))
    }

    const overflow = await room.forward({ jsonrpc: '2.0', id: 999, method: 'ping' })
    expect(overflow.status).toBe(429)

    room.close()
    await Promise.all(inflight)
  })

  it('通过 welcome 和 aliases 同步分组独立凭证映射，断开时自动清理', () => {
    const snapshots: Array<Record<string, string>> = []
    const room = new RelayRoom('main-channel-001', (_r, aliases) => {
      snapshots.push(Object.fromEntries(aliases))
    })
    const socket = new FakeSocket()
    room.attach(socket as unknown as WebSocket, '/ws')

    socket.emit(
      'message',
      JSON.stringify({
        type: 'welcome',
        workspace: '/ws',
        aliases: {
          'group-token-1234': 'readonly',
          'main-channel-001': 'all', // 与主频道冲突会被忽略
          short: 'coding' // 非法 channel 会被忽略
        }
      })
    )
    expect(snapshots.at(-1)).toEqual({ 'group-token-1234': 'readonly' })

    // 轮换凭证后通过 aliases 消息热更新
    socket.emit(
      'message',
      JSON.stringify({
        type: 'aliases',
        aliases: { 'group-token-5678': 'readonly' }
      })
    )
    expect(snapshots.at(-1)).toEqual({ 'group-token-5678': 'readonly' })

    // 断开连接时清空别名
    socket.emit('close')
    expect(snapshots.at(-1)).toEqual({})
    room.close()
  })

  it('socket 触发 error 时立即清理别名、终止连接并以 503 结束在途请求（不误报 504 超时）', async () => {
    const snapshots: Array<Record<string, string>> = []
    const room = new RelayRoom('err-channel-0001', (_r, aliases) => {
      snapshots.push(Object.fromEntries(aliases))
    })
    const socket = new FakeSocket()
    room.attach(socket as unknown as WebSocket, '/ws')
    socket.emit('message', JSON.stringify({ type: 'aliases', aliases: { 'alias-token-0001': 'readonly' } }))
    expect(snapshots.at(-1)).toEqual({ 'alias-token-0001': 'readonly' })

    const pending = room.forward({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    socket.emit('error', new Error('boom'))
    socket.emit('close')

    const result = await pending
    expect(socket.terminated).toBe(true)
    expect(snapshots.at(-1)).toEqual({})
    expect(result.status).toBe(503)
    expect(String((result.body as { error?: string })?.error)).toContain('断开')
    room.close()
  })

  it('替换连接时清空旧别名，且单房间别名数量上限为 100', () => {
    const snapshots: Array<Record<string, string>> = []
    const room = new RelayRoom('cap-channel-0001', (_r, aliases) => {
      snapshots.push(Object.fromEntries(aliases))
    })
    const first = new FakeSocket()
    const second = new FakeSocket()
    room.attach(first as unknown as WebSocket, '/ws')

    const many: Record<string, string> = {}
    for (let i = 0; i < 150; i += 1) {
      many[`alias-cap-${String(i).padStart(4, '0')}`] = 'readonly'
    }
    first.emit('message', JSON.stringify({ type: 'aliases', aliases: many }))
    expect(room.aliases.size).toBe(100)

    // 替换 socket 时清空旧别名
    room.attach(second as unknown as WebSocket, '/ws2')
    expect(room.aliases.size).toBe(0)
    expect(snapshots.at(-1)).toEqual({})
    room.close()
  })

  it('离线房间轮询不刷新 idleMs，发送队列超限时返回 503', async () => {
    const room = new RelayRoom('idle-channel-001')
    await new Promise((resolve) => setTimeout(resolve, 25))
    const before = room.idleMs
    const offline = await room.forward({ jsonrpc: '2.0', id: 1, method: 'ping' })
    expect(offline.status).toBe(503)
    expect(room.idleMs).toBeGreaterThanOrEqual(before)

    const socket = new FakeSocket()
    room.attach(socket as unknown as WebSocket, '/ws')
    socket.bufferedAmount = 9 * 1024 * 1024
    const overloaded = await room.forward({ jsonrpc: '2.0', id: 2, method: 'ping' })
    expect(overloaded.status).toBe(503)
    room.close()
  })
})
