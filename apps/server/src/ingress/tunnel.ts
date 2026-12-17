import { execFile, spawn, type ChildProcess } from 'node:child_process'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { centerHome } from '@iss-ai/mcp-center-shared/node'
import { ensureCloudflared, type CloudflaredBinary } from './cloudflared.js'
import { proxyFetch } from '../proxied-fetch.js'

/**
 * One implementation of "expose the local relay" shared by the console and the
 * CLI. Both entry points must do the same thing in the same order:
 *
 *   1. ensure the standalone cloudflared binary (download on first use)
 *   2. request a tunnel — quick (throwaway domain) or named (fixed hostname)
 *   3. wait until the domain actually works, not merely until it is assigned
 *
 * Anything that differs between the two fronts belongs in the caller (state
 * machine, persistence, terminal output), never in this file.
 */

const QUICK_URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i
const REGISTERED_PATTERN = /Registered tunnel connection/i
const URL_TIMEOUT_MS = 60_000
const REGISTER_TIMEOUT_MS = 20_000
/** A freshly assigned hostname needs ~10-20s at the edge before it answers. */
const EDGE_TIMEOUT_MS = 40_000
const EDGE_POLL_MS = 2_500
const PROBE_TIMEOUT_MS = 6_000

const RATE_LIMITED = /429|too many requests|rate.?limit/i
const QUIC_BLOCKED = /quic|7844/i

/** RFC 1123 FQDN: 1-253 chars, labels 1-63 chars, alphanumeric boundaries, no leading '-' or control/whitespace chars. */
const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
const TUNNEL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const TUNNEL_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export function isValidTunnelHostname(value: string): boolean {
  if (!value || value.length > 253 || value.startsWith('-')) return false
  return HOSTNAME_PATTERN.test(value)
}

export function isValidTunnelName(value: string): boolean {
  return TUNNEL_NAME_PATTERN.test(value)
}

export function validateTunnelHostname(raw: string): string {
  const value = raw.trim()
  if (!isValidTunnelHostname(value)) {
    throw new Error(`非法的域名（hostname）：${raw.slice(0, 80)}`)
  }
  return value
}

export function validateTunnelName(raw: string): string {
  const value = raw.trim()
  if (!isValidTunnelName(value)) {
    throw new Error(`非法的隧道名称（tunnelName）：${raw.slice(0, 80)}`)
  }
  return value
}

export type TunnelKind = 'quick' | 'named'
export type TunnelProtocol = 'quic' | 'http2'

export interface TunnelRequest {
  /** Origin cloudflared forwards to, e.g. http://127.0.0.1:8787 */
  origin: string
  /** Named tunnel hostname; omit for a throwaway quick tunnel. */
  hostname?: string
  /** Named tunnel name, defaults to mcp-center. */
  name?: string
  /** Directory holding tunnel.yml; defaults to ~/.mcp-center. */
  home?: string
  /**
   * 命名隧道缺少 cert.pem 时是否直接拉起浏览器授权。
   * 只有交互式终端（CLI）可以置 true；执行端托管的隧道必须保持 false。
   */
  allowInteractiveLogin?: boolean
  onLog?: (message: string, level?: 'info' | 'warn') => void
}

export interface TunnelSession {
  kind: TunnelKind
  /** Public origin, e.g. https://xxx.trycloudflare.com */
  origin: string
  /** Transport that actually carried the connection. */
  protocol?: TunnelProtocol
  binary: CloudflaredBinary
  /** True when <origin>/health answered before the wait window expired. */
  reachable: boolean
  /** Named tunnel metadata, absent for quick tunnels. */
  hostname?: string
  tunnelName?: string
  tunnelId?: string
  child: ChildProcess
  /** Tail of cloudflared's stderr, for explaining an unexpected exit. */
  detail: () => string
  stop(): void
}

export interface PreparedNamed {
  origin: string
  tunnelName: string
  tunnelId: string
  configPath: string
  credentialsPath: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function tunnelHome(explicit?: string): string {
  return explicit?.trim() || centerHome()
}

export function tunnelConfigPath(home = tunnelHome()): string {
  return path.join(home, 'tunnel.yml')
}

export function quickTunnelConfigPath(home = tunnelHome()): string {
  return path.join(home, 'quick-tunnel.yml')
}

async function ensureQuickTunnelConfig(home?: string): Promise<string> {
  if (process.platform !== 'win32') return '/dev/null'
  const file = quickTunnelConfigPath(tunnelHome(home))
  await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  await fs.promises.writeFile(file, '', { mode: 0o600 })
  return file
}

export function cloudflaredConfigDir(): string {
  return path.join(os.homedir(), '.cloudflared')
}

/** `cloudflared tunnel login` 的产物；命名隧道的唯一授权凭据。 */
export function cloudflareCertPath(): string {
  return path.join(cloudflaredConfigDir(), 'cert.pem')
}

/**
 * 只认有内容的 cert.pem。中断的授权、失败的回调都会留下 0 字节文件，
 * 若按「存在即已授权」判断，界面会显示已授权而 `tunnel create` 必然报错。
 */
export function hasCloudflareAuth(): boolean {
  try {
    return fs.statSync(cloudflareCertPath()).size > 0
  } catch {
    return false
  }
}

/**
 * 命名隧道的前置条件：`cert.pem` 存在。
 * 缺授权时，交互式终端可以直接拉起浏览器；控制台（stdio 是 MCP 通道）只能报错。
 */
export async function ensureCloudflareAuth(
  options: { allowInteractiveLogin?: boolean; onLog?: (message: string) => void } = {}
): Promise<void> {
  const log = options.onLog ?? (() => {})
  if (hasCloudflareAuth()) return
  if (!options.allowInteractiveLogin) {
    throw new Error(
      `命名隧道需要 Cloudflare 授权，当前缺少 ${cloudflareCertPath()}。在终端执行 npm run tunnel 并选择「命名隧道」会自动打开浏览器授权；控制台无法弹浏览器，授权后回来重试即可，或改用临时域名`
    )
  }
  const binary = await ensureCloudflared({ onProgress: log })
  await loginInteractively(binary, log)
}

/**
 * 就地完成浏览器授权。会等待用户在浏览器里确认（或直接关掉），
 * 所以只允许在交互式终端调用——执行端的 stdio 是 MCP 通道，绝不能被继承。
 */
async function loginInteractively(binary: CloudflaredBinary, log: (message: string) => void): Promise<void> {
  log('命名隧道需要 Cloudflare 授权，正在打开浏览器（选择域名并确认）…')
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(binary.path, ['tunnel', 'login'], { stdio: 'inherit' })
    child.once('error', (error) => reject(new Error(`无法启动 cloudflared：${error.message}`)))
    child.once('exit', (exitCode) => resolve(exitCode))
  })
  if (code !== 0) {
    throw new Error(`cloudflared tunnel login 未完成（code ${code ?? 0}），请重试或改用临时域名`)
  }
  if (!hasCloudflareAuth()) {
    throw new Error(`授权未完成：未生成 ${cloudflareCertPath()}。请重跑一次或在浏览器里重新确认`)
  }
  log(`授权完成，凭据已写入 ${cloudflareCertPath()}`)
}

/** Turn cloudflared's stderr tail into one actionable sentence. */
export function summarizeOutput(lines: string[]): string {
  const noise = /^(Version|GOOS|Settings|Generated Connector|ICMP proxy|Starting metrics|\+--|\|)/
  const interesting = lines.filter((line) => !noise.test(line.trim()) && line.trim().length > 0)
  const errors = interesting.filter((line) => /\b(ERR|ERROR|error=|failed|cannot|must|denied|refused)\b/i.test(line))
  const picked = errors.length > 0 ? errors[errors.length - 1] : interesting[interesting.length - 1]
  if (!picked) return ''
  return picked
    .replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s*/, '')
    .replace(/^(ERR|WRN|INF)\s+/, '')
    .slice(0, 300)
}

/**
 * cloudflared only says "code 1" out loud; the reason is one stderr line. Map
 * the two cases users actually hit to text they can act on.
 */
export function explainFailure(detail: string): string {
  if (RATE_LIMITED.test(detail)) {
    return 'Cloudflare 对 quick tunnel 限流（HTTP 429）：同一出口 IP 短时间内创建了太多临时隧道。请等几分钟再试，或改用固定域名（命名隧道 / 自有入口）'
  }
  if (QUIC_BLOCKED.test(detail)) {
    return '出站 7844（QUIC/TCP）被网络阻断，已自动改用 HTTP/2 仍失败：请在防火墙放行 7844，或改用命名隧道 / 自有入口'
  }
  return detail
}

const NOT_REGISTERED =
  '已分配到临时域名，但 cloudflared 没能连上 Cloudflare 边缘（此时公网访问会返回 530）。常见原因是本机代理把 argotunnel.com 解析成假 IP（198.18.x.x）且不转发 UDP：请在代理规则里让 *.argotunnel.com 直连，或改用固定域名'

/**
 * Proxy tools such as Clash/Surge answer DNS with a fake IP (198.18.0.0/15) and
 * only forward TCP, which silently breaks cloudflared's default QUIC transport.
 */
const FAKE_IP_RANGE = /^198\.(18|19)\./

export async function prefersHttp2(): Promise<boolean> {
  try {
    const lookup = dns.lookup('region1.v2.argotunnel.com', { all: true, family: 4 })
    const addresses = await Promise.race([
      lookup,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dns timeout')), 2500))
    ])
    return addresses.some((entry) => FAKE_IP_RANGE.test(entry.address))
  } catch {
    return false
  }
}

interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  error?: Error
}

function execFileAsync(file: string, args: string[], timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
          return
        }
        const errWithCode = error as NodeJS.ErrnoException & { code?: number | string }
        const code = typeof errWithCode.code === 'number' ? errWithCode.code : null
        resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), error })
      }
    )
  })
}

/**
 * Shared output collector attached once immediately after `spawn()` so URL
 * detection, registration detection, and spawn error propagation never race.
 */
export interface TunnelOutputCollector {
  detail: () => string
  waitForUrl: (pattern: RegExp, timeoutMs: number) => Promise<string>
  waitForRegistration: (timeoutMs: number) => Promise<boolean>
  detach: () => void
}

export function attachTunnelCollector(child: ChildProcess): TunnelOutputCollector {
  const stderrTail: string[] = []
  let combined = ''
  let spawnError: Error | undefined
  let exited = false
  let exitCode: number | null = null
  const listeners = new Set<() => void>()

  const notify = (): void => {
    for (const listener of [...listeners]) listener()
  }

  const appendChunk = (chunk: Buffer, isStderr: boolean): void => {
    const text = String(chunk)
    combined += text
    if (combined.length > 64_000) combined = combined.slice(-32_000)
    if (isStderr) {
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        stderrTail.push(line)
        if (stderrTail.length > 40) stderrTail.shift()
      }
    }
    notify()
  }

  const onStdout = (chunk: Buffer): void => appendChunk(chunk, false)
  const onStderr = (chunk: Buffer): void => appendChunk(chunk, true)
  const onError = (error: Error): void => {
    spawnError = error
    notify()
  }
  const onExit = (code: number | null): void => {
    exited = true
    exitCode = code
    notify()
  }

  child.stdout?.on('data', onStdout)
  child.stderr?.on('data', onStderr)
  child.once('error', onError)
  child.once('exit', onExit)

  const detail = (): string => summarizeOutput(stderrTail)

  const waitForUrl = (pattern: RegExp, timeoutMs: number): Promise<string> => {
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        if (spawnError) {
          cleanup()
          reject(new Error(`无法启动 cloudflared：${spawnError.message}`))
          return true
        }
        const match = combined.match(pattern)
        if (match) {
          cleanup()
          resolve(match[0])
          return true
        }
        if (exited) {
          cleanup()
          const d = detail()
          reject(new Error(`cloudflared 退出（code ${exitCode ?? 0}）${d ? `：${d}` : ''}`))
          return true
        }
        return false
      }

      const timer = setTimeout(() => {
        cleanup()
        const d = detail()
        reject(new Error(`等待 cloudflared 分配域名超时${d ? `：${d}` : ''}`))
      }, timeoutMs)

      const onUpdate = (): void => {
        check()
      }

      function cleanup(): void {
        clearTimeout(timer)
        listeners.delete(onUpdate)
      }

      listeners.add(onUpdate)
      check()
    })
  }

  const waitForRegistration = (timeoutMs: number): Promise<boolean> => {
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        if (spawnError) {
          cleanup()
          reject(new Error(`无法启动 cloudflared：${spawnError.message}`))
          return true
        }
        if (REGISTERED_PATTERN.test(combined)) {
          cleanup()
          resolve(true)
          return true
        }
        if (exited) {
          cleanup()
          resolve(false)
          return true
        }
        return false
      }

      const timer = setTimeout(() => {
        cleanup()
        resolve(false)
      }, timeoutMs)

      const onUpdate = (): void => {
        check()
      }

      function cleanup(): void {
        clearTimeout(timer)
        listeners.delete(onUpdate)
      }

      listeners.add(onUpdate)
      check()
    })
  }

  const detach = (): void => {
    listeners.clear()
    child.stdout?.off('data', onStdout)
    child.stderr?.off('data', onStderr)
    child.off('error', onError)
    child.off('exit', onExit)
  }

  return { detail, waitForUrl, waitForRegistration, detach }
}

async function probeHealthy(origin: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  try {
    // Must go through the same proxy the user's traffic uses, otherwise a
    // proxy-only network reports every tunnel as broken.
    const response = await proxyFetch(`${origin.replace(/\/+$/, '')}/health`, {
      signal: AbortSignal.timeout(timeoutMs)
    })
    return response.status >= 200 && response.status < 300
  } catch {
    return false
  }
}

async function waitForEdge(origin: string): Promise<boolean> {
  const deadline = Date.now() + EDGE_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (await probeHealthy(origin)) return true
    await sleep(EDGE_POLL_MS)
  }
  return false
}

/**
 * Startup check for a persisted public origin. Retries a couple of times so a
 * transient blip does not mark a working tunnel as dead.
 */
export async function verifyPublicOrigin(origin: string, attempts = 3): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await probeHealthy(origin, 5_000)) return true
    if (attempt < attempts - 1) await sleep(1_500)
  }
  return false
}

async function listTunnels(binary: string): Promise<Array<{ id?: string; name?: string }>> {
  const result = await execFileAsync(binary, ['tunnel', 'list', '--output', 'json'], 15_000)
  if (result.code !== 0) return []
  try {
    const parsed = JSON.parse(result.stdout || '[]') as unknown
    return Array.isArray(parsed) ? (parsed as Array<{ id?: string; name?: string }>) : []
  } catch {
    return []
  }
}

/**
 * Named tunnels need a Cloudflare-authorized identity: `cloudflared tunnel
 * login` writes cert.pem, `tunnel create` writes <id>.json. We reuse whatever
 * the user already authorized instead of asking for another account flow.
 */
async function prepareNamed(binary: CloudflaredBinary, request: TunnelRequest): Promise<PreparedNamed> {
  const rawHostname = request.hostname?.trim()
  if (!rawHostname) throw new Error('命名隧道缺少域名（hostname）')
  const hostname = validateTunnelHostname(rawHostname)

  const name = validateTunnelName(request.name?.trim() || 'mcp-center')
  const cert = cloudflareCertPath()
  if (!fs.existsSync(cert)) {
    throw new Error(
      `命名隧道需要 Cloudflare 授权，当前缺少 ${cert}。在终端执行 npm run tunnel:named -- ${hostname} 会自动打开浏览器授权；控制台无法弹浏览器，授权后点「重新获取」即可，或改用临时域名`
    )
  }

  const bin = binary.path
  const auth = (await listTunnels(bin)).find((item) => item.name === name)
  if (!auth?.id) {
    const created = await execFileAsync(bin, ['tunnel', 'create', name], 60_000)
    if (created.code !== 0) {
      const detail = (created.stderr || created.stdout || created.error?.message || '')
        .trim()
        .split('\n')
        .slice(-2)
        .join(' ')
      throw new Error(`创建命名隧道 ${name} 失败${detail ? `：${detail}` : ''}`)
    }
  }

  const tunnel = (await listTunnels(bin)).find((item) => item.name === name)
  if (!tunnel?.id) throw new Error(`未能创建或找到命名隧道 ${name}`)
  if (!TUNNEL_ID_PATTERN.test(tunnel.id)) {
    throw new Error(`非法的命名隧道 ID：${tunnel.id}`)
  }

  const credentials = path.join(cloudflaredConfigDir(), `${tunnel.id}.json`)
  if (!fs.existsSync(credentials)) {
    throw new Error(`缺少命名隧道凭据 ${credentials}，请重新执行 ${binary.path} tunnel create ${name}`)
  }

  // DNS is declarative and idempotent: an existing record is not an error.
  const routed = await execFileAsync(bin, ['tunnel', 'route', 'dns', name, hostname], 30_000)
  const routeLog =
    routed.code === 0
      ? undefined
      : (routed.stderr || routed.stdout || routed.error?.message || '').trim().split('\n')[0]

  const configPath = tunnelConfigPath(tunnelHome(request.home))
  await fs.promises.mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 })
  await fs.promises.writeFile(
    configPath,
    [
      `tunnel: ${JSON.stringify(tunnel.id)}`,
      `credentials-file: ${JSON.stringify(credentials)}`,
      'ingress:',
      `  - hostname: ${JSON.stringify(hostname)}`,
      `    service: ${JSON.stringify(request.origin)}`,
      '  - service: http_status:404',
      ''
    ].join('\n'),
    { mode: 0o600 }
  )

  request.onLog?.(`命名隧道 ${name}（${tunnel.id}）→ ${hostname}，配置写入 ${configPath}`)
  if (routeLog) {
    request.onLog?.(`DNS 记录未更新（可能已存在）：${routeLog}`, 'warn')
  }

  return {
    origin: `https://${hostname}`,
    tunnelName: name,
    tunnelId: tunnel.id,
    configPath,
    credentialsPath: credentials
  }
}

export function buildTunnelArgs(
  request: TunnelRequest,
  prepared: PreparedNamed | undefined,
  protocol: TunnelProtocol,
  quickConfigPath = process.platform === 'win32' ? quickTunnelConfigPath(tunnelHome(request.home)) : '/dev/null'
): string[] {
  const common = [
    '--no-autoupdate',
    '--loglevel',
    'info',
    // An ephemeral metrics port avoids the classic "code 1 right after start"
    // caused by a previous tunnel still holding 127.0.0.1:20241.
    '--metrics',
    '127.0.0.1:0'
  ]
  if (protocol === 'http2') common.push('--protocol', 'http2')

  if (prepared) {
    return ['tunnel', '--config', prepared.configPath, ...common, 'run', prepared.tunnelName]
  }
  // Explicitly override --config so cloudflared never inherits ~/.cloudflared/config.yml
  // (whose named-tunnel ingress rules + http_status:404 catch-all would hijack --url).
  return ['tunnel', '--config', quickConfigPath, '--url', request.origin, ...common]
}

/**
 * Spawn cloudflared, wait for a genuinely usable public origin, and return the
 * live session. Throws with a user-facing message when the tunnel cannot work.
 */
export async function openTunnel(request: TunnelRequest): Promise<TunnelSession> {
  const log = (message: string, level: 'info' | 'warn' = 'info'): void => request.onLog?.(message, level)
  const kind: TunnelKind = request.hostname ? 'named' : 'quick'

  log('检查 cloudflared 独立二进制…')
  const binary = await ensureCloudflared({ onProgress: (message) => log(message) })
  log(`cloudflared ${binary.version}（${binary.path}）`)

  if (kind === 'named') {
    await ensureCloudflareAuth({
      allowInteractiveLogin: request.allowInteractiveLogin,
      onLog: (message) => log(message)
    })
  }

  const prepared = kind === 'named' ? await prepareNamed(binary, request) : undefined
  const quickConfig = kind === 'quick' ? await ensureQuickTunnelConfig(request.home) : undefined

  const proxyDetected = await prefersHttp2()
  const order: TunnelProtocol[] = proxyDetected ? ['http2', 'quic'] : ['quic', 'http2']
  if (proxyDetected) {
    log('检测到代理把 argotunnel.com 解析为假 IP（198.18.x.x），优先使用 HTTP/2 建立隧道')
  }

  let lastError = ''
  for (let attempt = 0; attempt < order.length; attempt += 1) {
    const protocol = order[attempt]
    log(`以 ${protocol === 'http2' ? 'HTTP/2' : 'QUIC'} 建立隧道…`)

    const child = spawn(binary.path, buildTunnelArgs(request, prepared, protocol, quickConfig), {
      stdio: ['ignore', 'pipe', 'pipe']
    })

    const collector = attachTunnelCollector(child)
    const detail = collector.detail

    try {
      let origin = prepared?.origin ?? ''
      if (kind === 'quick') {
        origin = await collector.waitForUrl(QUICK_URL_PATTERN, URL_TIMEOUT_MS)
        log(`已分配域名 ${origin}（${protocol}），等待边缘连接…`)
      }

      const registered = await collector.waitForRegistration(REGISTER_TIMEOUT_MS)
      if (!registered) {
        lastError = detail()
        throw new Error(NOT_REGISTERED)
      }
      log(`边缘已注册（${protocol}），等待公网地址生效…`)

      // A registered connector is not a working hostname: the edge still needs
      // seconds to a minute before it forwards traffic.
      const reachable = await waitForEdge(origin)
      log(
        reachable ? `公网入口已就绪：${origin}` : `隧道已建立，但 40 秒内本机仍访问不到 ${origin}`,
        reachable ? 'info' : 'warn'
      )

      const session: TunnelSession = {
        kind,
        origin,
        protocol,
        binary,
        reachable,
        hostname: prepared ? validateTunnelHostname(request.hostname!) : undefined,
        tunnelName: prepared?.tunnelName,
        tunnelId: prepared?.tunnelId,
        child,
        detail,
        stop: () => {
          try {
            if (child.exitCode === null) child.kill('SIGTERM')
          } catch {
            // best effort
          }
        }
      }
      return session
    } catch (error) {
      lastError = lastError || detail()
      collector.detach()
      child.removeAllListeners()
      child.on('error', () => undefined)
      child.stderr?.removeAllListeners()
      child.stdout?.removeAllListeners()
      try {
        child.kill('SIGTERM')
      } catch {
        // best effort
      }

      // Rate limiting is not transient: retrying immediately makes it worse.
      const canRetry = attempt < order.length - 1 && !RATE_LIMITED.test(lastError)
      if (!canRetry) {
        const explained = explainFailure(lastError)
        const fallback = error instanceof Error ? error.message : String(error)
        throw new Error(explained || fallback, { cause: error })
      }

      log(`以 ${protocol} 启动失败${lastError ? `（${lastError}）` : ''}，改用 ${order[attempt + 1]} 重试`, 'warn')
      await sleep(1200)
    }
  }

  throw new Error(explainFailure(lastError) || '创建 Cloudflare Tunnel 失败')
}
