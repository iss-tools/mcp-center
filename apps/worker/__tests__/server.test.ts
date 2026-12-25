import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { startRelayServer, type RelayServer } from '../src/server.js'

function openWs(url: string, headers: Record<string, string> = {}): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers })
    let opened = false
    let welcomed = false
    const maybeDone = () => {
      if (opened && welcomed) resolve(ws)
    }
    ws.once('open', () => {
      opened = true
      maybeDone()
    })
    ws.once('message', () => {
      welcomed = true
      maybeDone()
    })
    ws.once('error', reject)
  })
}

function expectWsRejected(url: string, headers: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers })
    ws.once('open', () => {
      ws.close()
      reject(new Error('Expected WebSocket upgrade to be rejected'))
    })
    ws.once('error', () => resolve())
    ws.once('close', () => resolve())
  })
}

describe('RelayServer 安全与路由', () => {
  let server: RelayServer | undefined

  afterEach(async () => {
    await server?.close()
    server = undefined
  })

  it('拒绝来自反向代理 / Cloudflare Tunnel 的 /ws 升级（未配置 RELAY_DAEMON_SECRET 时）', async () => {
    server = await startRelayServer({ port: 0, daemonSecret: '' })
    const wsUrl = `ws://127.0.0.1:${server.port}/ws?channel=localchan1234`

    await expectWsRejected(wsUrl, { 'cf-connecting-ip': '203.0.113.10' })
    await expectWsRejected(wsUrl, { 'x-forwarded-for': '203.0.113.10' })

    // 本机直连允许
    const ws = await openWs(wsUrl)
    ws.close()
  })

  it('配置 RELAY_DAEMON_SECRET 时要求 /ws 携带匹配的 x-center-daemon-secret，并支持 header/Bearer 传 channel', async () => {
    server = await startRelayServer({ port: 0, daemonSecret: 'super-secret-token' })
    const base = `ws://127.0.0.1:${server.port}/ws`

    // 缺少或错误 secret 均拒绝
    await expectWsRejected(`${base}?channel=secretchan01`)
    await expectWsRejected(`${base}?channel=secretchan01`, { 'x-center-daemon-secret': 'wrong-secret' })

    // 正确 secret + Authorization: Bearer 传 channel（即使带 cf-connecting-ip 也允许）
    const wsBearer = await openWs(base, {
      'x-center-daemon-secret': 'super-secret-token',
      'cf-connecting-ip': '203.0.113.10',
      authorization: 'Bearer bearerchan01'
    })
    expect(server.rooms.has('bearerchan01')).toBe(true)
    wsBearer.close()

    // 正确 secret + x-center-channel 头
    const wsHeader = await openWs(base, {
      'x-center-daemon-secret': 'super-secret-token',
      'x-center-channel': 'headerchan01'
    })
    expect(server.rooms.has('headerchan01')).toBe(true)
    wsHeader.close()
  })
})
