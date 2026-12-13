import { CloudflareLogin, type CloudflareLoginStatus } from './cf-login.js'
import { findCloudflared, managedBinaryPath } from './cloudflared.js'
import type { LocalRelaySupervisor } from './local-relay.js'
import { hasCloudflareAuth, openTunnel, verifyPublicOrigin, type TunnelProtocol, type TunnelSession } from './tunnel.js'
import {
  normalizePublicOrigin,
  parseRelayEndpoint,
  type IngressMode,
  type IngressStatus
} from '@iss-ai/mcp-center-shared'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'

export { findCloudflared, managedBinaryPath }

/** Human label used in logs and the console, independent of the mode string. */
function kindOf(mode: IngressMode): IngressStatus['kind'] {
  if (mode === 'cloudflare-quick') return 'quick'
  if (mode === 'cloudflare-named') return 'named'
  if (mode === 'custom') return 'custom'
  return undefined
}

/**
 * Owns the public entrance in front of the relay.
 *
 * The console and `npm run tunnel` share one contract: the tunnel itself is
 * created by `openTunnel()` and its result is persisted into `config.ingress`.
 * This class is the read side of that contract — on startup it loads whatever
 * is stored, probes the origin, and either confirms it (`running`) or flags it
 * for renewal (`stale`) instead of silently wiping the user's setting.
 */
export class IngressManager {
  private session?: TunnelSession
  private state: IngressStatus['state'] = 'off'
  private managed = false
  private stopping = false
  private lastError?: string
  private startedAt?: string
  private verifiedAt?: string
  private verifying = false
  private pending?: Promise<IngressStatus>
  private binary?: string
  private binaryVersion?: string
  private binaryManaged = false
  private protocol?: TunnelProtocol
  private verifyToken = 0
  private startToken = 0
  /** Origin that already passed a probe; avoids re-probing on every config save. */
  private verifiedOrigin?: string
  /** 控制台内的 Cloudflare 授权会话（管道模式，不污染 MCP stdio）。 */
  private readonly login = new CloudflareLogin(() => this.publish())

  constructor(
    private readonly runtime: CenterRuntime,
    private readonly localRelay: LocalRelaySupervisor
  ) {
    this.syncFromConfig()
  }

  get(): IngressStatus {
    const { mode, publicOrigin, hostname, tunnelName, protocol } = this.runtime.config.ingress
    return {
      mode,
      state: this.state,
      publicOrigin,
      mcpUrl: publicOrigin
        ? `${publicOrigin.replace(/\/+$/, '')}/mcp?channel=${encodeURIComponent(this.runtime.config.channel)}`
        : '',
      managed: this.managed,
      startedAt: this.startedAt,
      lastError: this.lastError,
      binary: this.binary,
      version: this.binaryVersion,
      binaryManaged: this.binaryManaged,
      protocol: this.protocol ?? protocol,
      kind: kindOf(mode),
      hostname,
      tunnelName,
      verifiedAt: this.verifiedAt,
      verifying: this.verifying,
      authReady: hasCloudflareAuth(),
      authLogin: this.login.status(),
      canRenew: mode !== 'custom' && (this.state === 'stale' || this.state === 'error' || this.state === 'off')
    }
  }

  /** 控制台「开始授权」：拉起 cloudflared tunnel login 并返回授权地址。 */
  async startAuthLogin(): Promise<CloudflareLoginStatus> {
    const status = await this.login.start()
    this.publish()
    return status
  }

  /** Public origin in front of the relay, or '' when only the local address works. */
  get publicOrigin(): string {
    return this.runtime.config.ingress.publicOrigin
  }

  /**
   * Reconcile runtime state with the persisted config. Called on startup and
   * after any config update made from the console.
   */
  syncFromConfig(): void {
    const { mode, publicOrigin, protocol, tunnelName } = this.runtime.config.ingress

    // A cloudflared child we spawned only belongs to `cloudflare-*` modes.
    if (mode !== 'cloudflare-quick' && mode !== 'cloudflare-named') {
      this.stopSession()
      if (!publicOrigin) {
        this.state = 'off'
        this.startedAt = undefined
        this.lastError = undefined
      } else {
        // A user supplied entrance (frp, ngrok, reverse proxy) cannot be
        // re-created here; keep it and only verify it.
        this.state = 'running'
        this.startedAt = this.startedAt ?? new Date().toISOString()
      }
      this.publish()
      if (publicOrigin) void this.verify(publicOrigin, mode)
      return
    }

    if (!publicOrigin) {
      this.stopSession()
      this.state = 'off'
      this.startedAt = undefined
      this.lastError = undefined
      this.publish()
      return
    }

    // Already confirmed this exact origin: a settings save should not trigger
    // another round of /health probes.
    if (this.state === 'running' && this.verifiedOrigin === publicOrigin) {
      this.publish()
      return
    }

    // Config says an entrance exists. Report it, then check it: a quick tunnel
    // dies with its cloudflared process, and a named one may point at a tunnel
    // that is not running on this machine any more.
    this.managed = Boolean(this.session)
    this.state = 'running'
    this.startedAt = this.startedAt ?? new Date().toISOString()
    this.protocol = protocol
    this.binary ??= findCloudflared() ?? undefined
    this.publish()
    void this.verify(publicOrigin, mode, tunnelName)
  }

  /**
   * Probe a stored origin. Success keeps `running`; failure moves to `stale`,
   * which keeps the URL visible and tells the user to re-request instead of
   * pretending the entrance still works.
   */
  private async verify(origin: string, mode: IngressMode, tunnelName?: string): Promise<void> {
    const token = (this.verifyToken += 1)
    this.verifying = true
    this.publish()

    const ok = await verifyPublicOrigin(origin)
    if (token !== this.verifyToken) return

    this.verifying = false
    if (ok) {
      this.state = 'running'
      this.verifiedAt = new Date().toISOString()
      this.verifiedOrigin = origin
      this.lastError = undefined
      this.publish()
      this.runtime.logger.log({
        level: 'info',
        tool: 'system',
        operation: 'read',
        message: `公网入口 ${origin} 校验通过，继续可用`
      })
      return
    }

    this.state = 'stale'
    this.verifiedAt = undefined
    this.verifiedOrigin = undefined
    if (mode === 'cloudflare-named') {
      this.lastError = `固定域名 ${origin} 当前不可达：保存的命名隧道${tunnelName ? ` ${tunnelName}` : ''}没有在本机运行。点「重新连接」用同一域名重启隧道。`
    } else if (mode === 'cloudflare-quick') {
      this.lastError = `上次申请的临时地址 ${origin} 已失效：trycloudflare 域名随 cloudflared 进程退出而回收。点「重新获取」申请一个新地址。`
    } else {
      this.lastError = `公网地址 ${origin} 暂时不可达。请确认对端服务与本地代理是否正常，或重新填写入口。`
    }
    this.publish()
    this.runtime.logger.log({
      level: 'warn',
      tool: 'system',
      operation: 'read',
      message: this.lastError
    })
  }

  /**
   * 应用启动时自动建立公网入口：
   * - 已配置自有入口（custom）时保持原样，不覆盖用户设置；
   * - 已设置命名隧道域名（hostname）时优先自动连接该命名隧道（若公网已可达则直接复用）；
   * - 未设置命名隧道时自动申请一个随机临时域名（quick tunnel）。
   */
  async autoStart(): Promise<IngressStatus> {
    const configured = this.runtime.config.ingress
    if (configured.mode === 'custom' && configured.publicOrigin) {
      return this.get()
    }
    const endpoint = parseRelayEndpoint(this.runtime.config.relayUrl)
    if (!endpoint.local) {
      return this.get()
    }

    const hostname = configured.hostname?.trim()
    if (hostname) {
      if (configured.publicOrigin && (await verifyPublicOrigin(configured.publicOrigin, 1))) {
        this.state = 'running'
        this.verifiedAt = new Date().toISOString()
        this.verifiedOrigin = configured.publicOrigin
        this.lastError = undefined
        this.publish()
        return this.get()
      }
      return this.start(hostname, 'named')
    }

    return this.start(undefined, 'quick')
  }

  /**
   * Request a tunnel: no hostname means a throwaway quick tunnel, a hostname
   * means a named tunnel on that fixed domain. Passing `kind: 'quick'` always
   * requests a fresh quick tunnel instead of reusing a previously saved named
   * hostname.
   */
  start(hostname?: string, kind?: 'quick' | 'named'): Promise<IngressStatus> {
    if (this.pending) return this.pending
    this.pending = this.startInternal(hostname, kind)
    return this.pending
  }

  private async startInternal(hostname?: string, kind?: 'quick' | 'named'): Promise<IngressStatus> {
    const token = (this.startToken += 1)
    const configured = this.runtime.config.ingress
    const desired =
      kind === 'quick'
        ? undefined
        : hostname?.trim() || (configured.mode === 'cloudflare-named' ? configured.hostname : undefined)
    const current = this.session?.hostname ?? undefined

    // Same tunnel is already up: nothing to re-request (unless user explicitly asked for a new quick tunnel).
    if (kind !== 'quick' && this.session && current === (desired || undefined)) return this.get()

    try {
      const endpoint = parseRelayEndpoint(this.runtime.config.relayUrl)
      if (!endpoint.local) {
        throw new Error(
          `执行端当前连接的是远端中继（${this.runtime.config.relayUrl}），本机 Cloudflare Tunnel 无法生效。请先把中继地址改回 http://127.0.0.1:8787，或直接填写已有的公网入口。`
        )
      }

      this.stopSession()
      this.verifyToken += 1
      this.state = 'starting'
      this.lastError = undefined
      this.verifying = false
      this.publish()

      // The tunnel is pointless without something behind it.
      const relay = await this.localRelay.start()
      if (token !== this.startToken) return this.get()
      if (!relay.running) {
        throw new Error(relay.lastError ?? `本地中继未就绪（${relay.url}）`)
      }

      const session = await openTunnel({
        origin: endpoint.origin,
        hostname: desired,
        name: configured.tunnelName || 'mcp-center',
        onLog: (message, level) => {
          if (token !== this.startToken) return
          this.runtime.logger.log({
            level: level === 'warn' ? 'warn' : 'info',
            tool: 'system',
            operation: 'read',
            message
          })
          this.publish()
        }
      })

      if (token !== this.startToken) {
        session.stop()
        return this.get()
      }

      this.session = session
      this.managed = true
      this.stopping = false
      this.binary = session.binary.path
      this.binaryVersion = session.binary.version
      this.binaryManaged = session.binary.managed
      this.protocol = session.protocol
      this.state = 'running'
      this.startedAt = new Date().toISOString()
      this.verifiedAt = session.reachable ? this.startedAt : undefined
      this.verifiedOrigin = session.reachable ? session.origin : undefined
      this.lastError = session.reachable
        ? undefined
        : '隧道已建立，但本机 40 秒内仍访问不到公共地址（多半是代理没有转发该域名），可在外部客户端直接验证'

      const mode: IngressMode = session.kind === 'named' ? 'cloudflare-named' : 'cloudflare-quick'
      this.runtime.updateConfig({
        ingress: {
          mode,
          publicOrigin: session.origin,
          hostname: session.hostname,
          tunnelName: session.tunnelName,
          tunnelId: session.tunnelId,
          protocol: session.protocol,
          updatedAt: this.startedAt
        }
      })

      session.child.on('exit', (code) => {
        if (this.session !== session) return
        this.session = undefined
        this.managed = false
        if (this.stopping) return
        this.state = 'error'
        const detail = session.detail()
        this.lastError = `cloudflared 已退出（code ${code ?? 0}）${detail ? `：${detail}` : ''}`
        this.publish()
        this.runtime.logger.log({
          level: 'warn',
          tool: 'system',
          operation: 'read',
          message: this.lastError
        })
      })

      this.runtime.logger.log({
        level: session.reachable ? 'info' : 'warn',
        tool: 'system',
        operation: 'read',
        message: `Cloudflare Tunnel 已建立：${session.origin}${session.reachable ? '（公网已就绪）' : '（公网未验证通过）'}`
      })
      this.publish()
      return this.get()
    } catch (error) {
      if (token !== this.startToken) return this.get()
      this.lastError = error instanceof Error ? error.message : String(error)
      this.state = 'error'
      this.stopSession()
      this.publish()
      this.runtime.logger.log({
        level: 'warn',
        tool: 'system',
        operation: 'read',
        message: `公网入口申请失败：${this.lastError}`
      })
      return this.get()
    } finally {
      if (token === this.startToken) this.pending = undefined
    }
  }

  /** Called when the user stops the tunnel from the console. */
  stop(reason = '已停止 Cloudflare Tunnel'): void {
    this.startToken += 1
    this.pending = undefined
    this.stopSession()
    this.verifyToken += 1
    this.managed = false
    this.state = 'off'
    this.startedAt = undefined
    this.verifiedAt = undefined
    this.verifiedOrigin = undefined
    this.verifying = false
    this.lastError = undefined
    if (
      this.runtime.config.ingress.mode === 'cloudflare-quick' ||
      this.runtime.config.ingress.mode === 'cloudflare-named'
    ) {
      // Keep hostname/tunnelName: the next request can reuse the same identity.
      this.runtime.updateConfig({ ingress: { mode: 'local', publicOrigin: '' } })
    }
    this.runtime.logger.log({ level: 'info', tool: 'system', operation: 'read', message: reason })
    this.publish()
  }

  /**
   * Point the public entrance at a user supplied domain: frp, ngrok, a VPS
   * reverse proxy, or a named Cloudflare tunnel managed elsewhere. When the
   * domain actually terminates at a remote relay, `useAsRelay` also moves
   * relayUrl there.
   */
  applyCustom(input: string, useAsRelay: boolean): { origin: string; relayUrlChanged: boolean } {
    const origin = normalizePublicOrigin(input)
    if (!origin) {
      throw new Error('公网地址不合法，请填写例如 https://mcp.example.com 或 http://203.0.113.10:8787')
    }

    this.startToken += 1
    this.pending = undefined
    this.stopSession()
    this.verifyToken += 1
    this.managed = false

    const previousRelay = this.runtime.config.relayUrl
    this.runtime.updateConfig({
      ingress: { mode: 'custom', publicOrigin: origin, updatedAt: new Date().toISOString() },
      ...(useAsRelay ? { relayUrl: origin } : {})
    })

    this.state = 'running'
    this.startedAt = new Date().toISOString()
    this.verifiedAt = undefined
    this.verifiedOrigin = undefined
    this.lastError = undefined
    this.runtime.logger.log({
      level: 'info',
      tool: 'system',
      operation: 'read',
      message: `公网入口设置为 ${origin}${useAsRelay ? '（同时作为执行端中继地址）' : ''}`
    })
    this.publish()
    void this.verify(origin, 'custom')
    return { origin, relayUrlChanged: this.runtime.config.relayUrl !== previousRelay }
  }

  /** Drop the public entrance; only the local relay address remains usable. */
  clear(): void {
    this.startToken += 1
    this.pending = undefined
    this.stopSession()
    this.verifyToken += 1
    this.managed = false
    this.state = 'off'
    this.startedAt = undefined
    this.verifiedAt = undefined
    this.verifiedOrigin = undefined
    this.verifying = false
    this.lastError = undefined
    this.runtime.updateConfig({ ingress: { mode: 'local', publicOrigin: '' } })
    this.publish()
  }

  dispose(): void {
    this.startToken += 1
    this.pending = undefined
    this.login.dispose()
    this.stopSession()
  }

  private stopSession(): void {
    this.stopping = true
    const session = this.session
    this.session = undefined
    if (!session) return
    session.stop()
  }

  private publish(): void {
    this.runtime.setIngressStatus(this.get())
  }
}
