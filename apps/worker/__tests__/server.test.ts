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

  it('别名不能覆写其它房间已占用的 alias，且真实房间接入时优先并清除同名别名', async () => {
    server = await startRelayServer({ port: 0, daemonSecret: '' })
    const wsBase = `ws://127.0.0.1:${server.port}/ws`

    const wsA = await openWs(`${wsBase}?channel=room-alpha-001`)
    const wsB = await openWs(`${wsBase}?channel=room-beta-0002`)

    const respondWith = (ws: WebSocket, tag: string) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as {
          type: string
          rid?: string
          endpoint?: string
          payload?: { id?: unknown }
        }
        if (msg.type === 'request' && msg.rid) {
          ws.send(
            JSON.stringify({
              type: 'response',
              rid: msg.rid,
              payload: { jsonrpc: '2.0', id: msg.payload?.id, result: { from: tag, endpoint: msg.endpoint ?? '' } }
            })
          )
        }
      })
    }
    respondWith(wsA, 'alpha')
    respondWith(wsB, 'beta')

    // A 先声明 shared-alias-01 -> readonly
    wsA.send(JSON.stringify({ type: 'aliases', aliases: { 'shared-alias-01': 'readonly' } }))
    await new Promise((r) => setTimeout(r, 20))

    // B 试图抢占同一个 shared-alias-01 -> coding，应被忽略
    wsB.send(JSON.stringify({ type: 'aliases', aliases: { 'shared-alias-01': 'coding' } }))
    await new Promise((r) => setTimeout(r, 20))

    const res1 = await fetch(`${server.url}/mcp?channel=shared-alias-01`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    })
    const body1 = (await res1.json()) as { result: { from: string; endpoint: string } }
    expect(body1.result).toEqual({ from: 'alpha', endpoint: 'readonly' })

    // 现在真实房间以 shared-alias-01 连上 /ws，应清除别名并优先路由到真实房间
    const wsReal = await openWs(`${wsBase}?channel=shared-alias-01`)
    respondWith(wsReal, 'real')

    const res2 = await fetch(`${server.url}/mcp?channel=shared-alias-01`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    })
    const body2 = (await res2.json()) as { result: { from: string; endpoint: string } }
    expect(body2.result).toEqual({ from: 'real', endpoint: '' })

    wsA.close()
    wsB.close()
    wsReal.close()
  })
})
