import { readJsonBody } from '../body.js'
import type { ApiHandler, ApiRouter } from '../router.js'

export function registerConfigRoutes(router: ApiRouter): void {
  const saveConfig: ApiHandler = async ({ req, runtime, relay, deps, send }) => {
    const body = await readJsonBody<Record<string, unknown>>(req)
    const previous = runtime.config
    let next
    try {
      next = runtime.updateConfig(body)
    } catch (error) {
      send(400, { error: error instanceof Error ? error.message : String(error) })
      return
    }
    const wasManagedRelay = deps.localRelay.get().managed
    const relayChanged = next.relayUrl !== previous.relayUrl
    const restartRequired = next.uiPort !== previous.uiPort
    deps.localRelay.syncFromConfig()
    if (wasManagedRelay && relayChanged && deps.localRelay.get().local) {
      await deps.localRelay.start()
    }
    if (relayChanged || next.channel !== previous.channel || next.relayTimeoutMs !== previous.relayTimeoutMs) {
      // Reconnect whenever the client is meant to be online, including when
      // it is currently retrying a bad address.
      if (relay.connected || relay.active) relay.reconnect()
    }
    deps.ingress.syncFromConfig()
    send(200, { ok: true, config: next, restartRequired })
  }

  router.add('PUT', '/api/config', saveConfig)
  router.add('POST', '/api/config', saveConfig)
}
