import type { ApiRouter } from '../router.js'

export function registerRelayRoutes(router: ApiRouter): void {
  router.add('POST', '/api/relay/local/start', async ({ deps, send }) => {
    const status = await deps.localRelay.start()
    send(status.running ? 200 : 500, { ok: status.running, localRelay: status })
  })

  router.add('POST', '/api/relay/local/stop', ({ deps, send }) => {
    deps.localRelay.stop()
    send(200, { ok: true, localRelay: deps.localRelay.get() })
  })

  router.add('POST', '/api/relay/connect', ({ relay, runtime, send }) => {
    relay.connect()
    send(200, { ok: true, relay: runtime.relayStatus })
  })

  router.add('POST', '/api/relay/disconnect', ({ relay, runtime, send }) => {
    relay.disconnect()
    send(200, { ok: true, relay: runtime.relayStatus })
  })

  router.add('POST', '/api/relay/reconnect', ({ relay, runtime, send }) => {
    relay.reconnect()
    send(200, { ok: true, relay: runtime.relayStatus })
  })

  /**
   * 轮换频道密钥：旧 channel 立刻失效。
   *
   * 中继按 channel 分房间，只改配置不会换房——已连接的客户端还在旧房间里，
   * 所以这里顺手重连一次，让新密钥真正生效。
   */
  router.add('POST', '/api/relay/rotate-channel', ({ relay, runtime, send }) => {
    const result = runtime.rotateChannel()
    if (runtime.relayStatus.state !== 'disconnected') relay.reconnect()
    send(200, { ok: true, ...result, relay: runtime.relayStatus })
  })
}
