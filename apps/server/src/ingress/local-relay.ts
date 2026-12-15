import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseRelayEndpoint, type LocalRelayStatus } from '@iss-ai/mcp-center-shared'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'

const START_TIMEOUT_MS = 12_000
const PROBE_INTERVAL_MS = 5_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function resolveWorkerPackageEntry(): string | null {
  try {
    const resolved = import.meta.resolve('@iss-ai/mcp-center-worker')
    return resolved.startsWith('file://') ? fileURLToPath(resolved) : resolved
  } catch {
    return null
  }
}

/** Locate the built relay entry so the daemon can run it as a child process. */
export function relayEntryPoint(): string | null {
  const candidates = [
    process.env.MCP_CENTER_RELAY_ENTRY,
    resolveWorkerPackageEntry(),
    path.resolve(import.meta.dirname, '../../../worker/dist/index.js'),
    path.resolve(process.cwd(), 'apps/worker/dist/index.js')
  ].filter((item): item is string => Boolean(item))

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

async function probeHealth(origin: string, timeoutMs = 800): Promise<boolean> {
  try {
    const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(timeoutMs) })
    return response.ok
  } catch {
    return false
  }
}

/**
 * Keeps the local relay reachable: probes the configured port, can spawn the
 * relay on demand, and publishes its state so the console can show it.
 */
export class LocalRelaySupervisor {
  private child?: ChildProcess
  private childPortValue?: number
  private reachable = false
  private managed = false
  private stopping = false
  private lastError?: string
  private tail = ''
  private starting?: Promise<LocalRelayStatus>
  private readonly timer: NodeJS.Timeout
  private readonly _daemonSecret: string

  constructor(private readonly runtime: CenterRuntime) {
    this._daemonSecret = process.env.RELAY_DAEMON_SECRET?.trim() || crypto.randomBytes(24).toString('base64url')
    this.publish()
    this.timer = setInterval(() => {
      if (!this.child) void this.recheck()
    }, PROBE_INTERVAL_MS)
    this.timer.unref?.()
    void this.recheck()
  }

  /** 本进程拉起的本地中继使用的守护密钥，供 RelayClient 在 /ws 握手中出示。 */
  get daemonSecret(): string {
    return this._daemonSecret
  }

  get(): LocalRelayStatus {
    const endpoint = parseRelayEndpoint(this.runtime.config.relayUrl)
    return {
      url: endpoint.origin,
      port: endpoint.port,
      local: endpoint.local,
      running: this.reachable,
      managed: this.managed,
      pid: this.child?.pid,
      lastError: this.lastError
    }
  }

  /** Re-read the relay URL after a config change (port may have moved). */
  syncFromConfig(): void {
    if (!this.child) {
      void this.recheck()
      return
    }
    const endpoint = parseRelayEndpoint(this.runtime.config.relayUrl)
    if (!endpoint.local || endpoint.port !== this.childPortValue) {
      this.stop()
    }
    this.publish()
  }

  async recheck(): Promise<void> {
    const endpoint = parseRelayEndpoint(this.runtime.config.relayUrl)
    if (!endpoint.local) {
      this.reachable = false
      this.publish()
      return
    }
    const reachable = await probeHealth(endpoint.origin)
    if (reachable !== this.reachable && !this.starting) {
      this.reachable = reachable
      if (reachable) this.lastError = undefined
      this.publish()
    }
  }

  async start(): Promise<LocalRelayStatus> {
    if (this.starting) return this.starting
    this.starting = this.startInternal()
    try {
      return await this.starting
    } finally {
      this.starting = undefined
    }
  }

  private async startInternal(): Promise<LocalRelayStatus> {
    const endpoint = parseRelayEndpoint(this.runtime.config.relayUrl)

    if (!endpoint.local) {
      this.lastError = `中继地址 ${this.runtime.config.relayUrl} 不是本机，无需启动本地中继`
      this.publish()
      return this.get()
    }

    if (await probeHealth(endpoint.origin)) {
      this.reachable = true
      this.lastError = undefined
      this.publish()
      return this.get()
    }

    if (this.child) {
      this.publish()
      return this.get()
    }

    const entry = relayEntryPoint()
    if (!entry) {
      this.lastError = '未找到中继构建产物，请先执行 npm run build'
      this.publish()
      return this.get()
    }

    this.stopping = false
    this.tail = ''
    const env: NodeJS.ProcessEnv = { ...process.env, RELAY_DAEMON_SECRET: this._daemonSecret }
    if ('electron' in process.versions) {
      env[['ELECTRON', 'RUN', 'AS', 'NODE'].join('_')] = '1'
    }
    const child = spawn(process.execPath, [entry, '--port', String(endpoint.port)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env
    })
    this.child = child
    this.childPortValue = endpoint.port
    this.managed = true

    const capture = (chunk: Buffer) => {
      this.tail = `${this.tail}${String(chunk)}`.slice(-600)
    }
    child.stdout?.on('data', capture)
    child.stderr?.on('data', capture)

    let childExited = false

    child.on('error', (error) => {
      childExited = true
      this.lastError = `本地中继启动失败：${error.message}`
      if (this.child === child) {
        this.child = undefined
        this.managed = false
        this.reachable = false
      }
      this.publish()
    })

    child.on('exit', (code) => {
      childExited = true
      if (this.child !== child) return
      this.child = undefined
      this.managed = false
      this.reachable = false
      if (!this.stopping && code) {
        const detail = this.tail.trim().split('\n').slice(-2).join(' ')
        this.lastError = `本地中继退出（code ${code}）${detail ? `：${detail}` : ''}`
        this.runtime.logger.log({
          level: 'warn',
          tool: 'system',
          operation: 'read',
          message: this.lastError
        })
      }
      this.publish()
    })

    const deadline = Date.now() + START_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (childExited || this.child !== child) {
        return this.get()
      }
      if (await probeHealth(endpoint.origin, 500)) {
        if (childExited || this.child !== child) return this.get()
        this.reachable = true
        this.lastError = undefined
        this.runtime.logger.log({
          level: 'info',
          tool: 'system',
          operation: 'read',
          message: `本地中继已启动：${endpoint.origin}`
        })
        this.publish()
        return this.get()
      }
      if (childExited || this.child !== child) {
        return this.get()
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await sleep(Math.min(250, remaining))
    }

    const detail = this.tail.trim().split('\n').slice(-2).join(' ')
    if (this.child === child) {
      this.stopping = true
      this.child = undefined
      this.managed = false
      this.reachable = false
      try {
        child.kill('SIGTERM')
      } catch {
        // best effort
      }
    }
    this.lastError = `本地中继启动超时，请检查端口 ${endpoint.port} 是否被占用${detail ? `：${detail}` : ''}`
    this.publish()
    return this.get()
  }

  stop(): void {
    const child = this.child
    if (!child) {
      // Not owned by the daemon: re-probe so the console reflects reality
      // instead of assuming the relay is gone.
      void this.recheck()
      return
    }
    this.stopping = true
    this.child = undefined
    this.managed = false
    this.reachable = false
    try {
      child.kill('SIGTERM')
    } catch {
      // best effort
    }
    this.runtime.logger.log({
      level: 'info',
      tool: 'system',
      operation: 'read',
      message: '本地中继已停止'
    })
    this.publish()
  }

  dispose(): void {
    clearInterval(this.timer)
    this.stop()
  }

  private publish(): void {
    this.runtime.setLocalRelayStatus(this.get())
  }
}
