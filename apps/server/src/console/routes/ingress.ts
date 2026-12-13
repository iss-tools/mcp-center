import { isValidTunnelHostname, isValidTunnelName } from '../../ingress/tunnel.js'
import { HttpError, readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

export function registerIngressRoutes(router: ApiRouter): void {
  router.add('POST', '/api/ingress/auth/login', async ({ runtime, deps, send }) => {
    // 控制台自己拉起 cloudflared tunnel login，等日志里的授权地址回传。
    // 浏览器那一下仍要人来点（Cloudflare 账号授权无法脚本化），但不需要再开终端。
    try {
      const status = await deps.ingress.startAuthLogin()
      runtime.logger.log({
        level: status.state === 'failed' ? 'warn' : 'info',
        tool: 'system',
        operation: 'execute',
        message:
          status.state === 'done'
            ? 'Cloudflare 授权已就绪'
            : status.state === 'pending'
              ? `等待 Cloudflare 授权：${status.url ?? '未拿到授权地址'}`
              : `Cloudflare 授权失败：${status.error ?? '未知原因'}`
      })
      send(status.state === 'failed' ? 500 : 200, { ok: status.state !== 'failed', authLogin: status })
    } catch (error) {
      send(500, { error: error instanceof Error ? error.message : String(error) })
    }
  })

  router.add('POST', '/api/ingress/tunnel/start', async ({ req, runtime, relay, deps, send }) => {
    const body = await readJsonBody<{ hostname?: unknown; kind?: 'quick' | 'named' }>(req)
    const kind = body.kind === 'quick' || body.kind === 'named' ? body.kind : undefined

    let hostname: string | undefined
    if (body.hostname !== undefined && body.hostname !== null) {
      if (typeof body.hostname !== 'string') {
        throw new HttpError(400, 'hostname 必须是字符串')
      }
      const trimmed = body.hostname.trim()
      if (trimmed) {
        if (!isValidTunnelHostname(trimmed)) {
          throw new HttpError(400, `非法的域名（hostname）：${trimmed.slice(0, 80)}`)
        }
        hostname = trimmed
      }
    }

    if (kind !== 'quick') {
      const configuredName = runtime.config.ingress.tunnelName?.trim()
      if (configuredName && !isValidTunnelName(configuredName)) {
        throw new HttpError(400, `非法的隧道名称（tunnelName）：${configuredName.slice(0, 80)}`)
      }
      const fallbackHostname =
        !hostname && runtime.config.ingress.mode === 'cloudflare-named'
          ? runtime.config.ingress.hostname?.trim()
          : undefined
      if (fallbackHostname && !isValidTunnelHostname(fallbackHostname)) {
        throw new HttpError(400, `配置中的域名（hostname）不合法：${fallbackHostname.slice(0, 80)}`)
      }
    }

    // 隧道建好但执行端没连上中继就没有意义，一键申请时顺手连上。
    if (!relay.connected && !relay.active) relay.connect()
    // cloudflared usually answers in a few seconds, but can take longer:
    // return right away and stream progress through the status event.
    // No hostname = quick tunnel; a hostname = named tunnel on that domain.
    void deps.ingress.start(hostname, kind)
    send(202, { ok: true, ingress: deps.ingress.get() })
  })

  router.add('POST', '/api/ingress/tunnel/stop', ({ runtime, deps, send }) => {
    deps.ingress.stop()
    send(200, { ok: true, ingress: deps.ingress.get(), config: runtime.config })
  })

  router.add('POST', '/api/ingress/custom', async ({ req, runtime, relay, deps, send }) => {
    const body = await readJsonBody<{ origin?: string; useAsRelay?: boolean }>(req)
    try {
      const result = deps.ingress.applyCustom(String(body.origin ?? ''), Boolean(body.useAsRelay))
      if (result.relayUrlChanged) {
        deps.localRelay.syncFromConfig()
        if (relay.connected || relay.active) relay.reconnect()
      }
      send(200, { ok: true, ...result, config: runtime.config, ingress: deps.ingress.get() })
    } catch (error) {
      send(400, { error: error instanceof Error ? error.message : String(error) })
    }
  })

  router.add('POST', '/api/ingress/local', ({ runtime, deps, send }) => {
    deps.ingress.clear()
    send(200, { ok: true, ingress: deps.ingress.get(), config: runtime.config })
  })
}
