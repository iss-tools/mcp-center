import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface RuntimePaths {
  serverEntry: string
  workerEntry: string
  webDist: string
}

export interface ResolvePathsInput {
  isPackaged: boolean
  /** 指向 apps/electron 目录（开发/未打包态） */
  appDir: string
  /** 指向 Electron process.resourcesPath（打包态） */
  resourcesPath: string
}

/**
 * 解析服务端、中继与前端静态资源的路径。
 * 打包态从 extraResources 读取自包含产物；未打包态直接指向 monorepo 内的构建目录。
 */
export function resolveRuntimePaths(input: ResolvePathsInput): RuntimePaths {
  if (input.isPackaged) {
    return {
      serverEntry: path.join(input.resourcesPath, 'server', 'index.mjs'),
      workerEntry: path.join(input.resourcesPath, 'worker', 'index.mjs'),
      webDist: path.join(input.resourcesPath, 'web')
    }
  }
  const repoApps = path.resolve(input.appDir, '..')
  return {
    serverEntry: path.join(repoApps, 'server', 'dist', 'index.js'),
    workerEntry: path.join(repoApps, 'worker', 'dist', 'index.js'),
    webDist: path.join(repoApps, 'web', 'dist')
  }
}

function validPort(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65_535) return undefined
  return parsed
}

/** 解析当前生效的配置文件路径，与 `@iss-ai/mcp-center-shared` 保持一致。 */
export function resolveConfigFilePath(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const direct = env.MCP_CENTER_CONFIG?.trim()
  if (direct) return direct
  const centerHome = env.MCP_CENTER_HOME?.trim() || path.join(home, '.mcp-center')
  return path.join(centerHome, 'config.json')
}

/**
 * 解析控制台端口：
 * 1. 显式传入的 `explicitPort` 或环境变量 `MCP_CENTER_UI_PORT` 优先；
 * 2. 否则读取 `~/.mcp-center/config.json` 中的 `uiPort`，保证控制台改端口重启后生效；
 * 3. 最后回退默认 8899。
 */
export function resolveConfiguredUiPort(options?: {
  explicitPort?: number
  env?: NodeJS.ProcessEnv
  configFile?: string
  fallback?: number
}): { port: number; pinned: boolean } {
  const env = options?.env ?? process.env
  const fromExplicit = validPort(options?.explicitPort)
  if (fromExplicit) return { port: fromExplicit, pinned: true }

  const fromEnv = validPort(env.MCP_CENTER_UI_PORT?.trim())
  if (fromEnv) return { port: fromEnv, pinned: true }

  const file = options?.configFile ?? resolveConfigFilePath(env)
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { uiPort?: unknown }
      const fromConfig = validPort(parsed?.uiPort)
      if (fromConfig) return { port: fromConfig, pinned: false }
    }
  } catch {
    // 配置文件损坏或不可读时安全回退
  }

  return { port: options?.fallback ?? 8899, pinned: false }
}

/**
 * macOS / Linux 从 Finder、Dock 或桌面图标启动 Electron 时，系统注入的 PATH 极简，
 * 会导致外部 stdio MCP（npx / uvx / node / python3）或 cloudflared 报 ENOENT。
 * 这里把常见的包管理器与用户可执行目录补齐并去重。
 */
export function buildDesktopPath(
  currentPath: string | undefined,
  platform: NodeJS.Platform = process.platform,
  home = os.homedir()
): string | undefined {
  if (platform === 'win32') return currentPath

  const extras = [
    ...(platform === 'darwin' ? ['/opt/homebrew/bin', '/opt/homebrew/sbin'] : []),
    '/usr/local/bin',
    '/usr/local/sbin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.asdf', 'shims'),
    path.join(home, '.bun', 'bin'),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin'
  ]

  const existing = (currentPath ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)

  const seen = new Set<string>()
  const merged: string[] = []
  for (const item of [...existing, ...extras]) {
    if (seen.has(item)) continue
    seen.add(item)
    merged.push(item)
  }
  return merged.join(path.delimiter)
}

export interface ServerEnvOptions {
  baseEnv: NodeJS.ProcessEnv
  paths: RuntimePaths
  uiPort?: number
  /** 仅当端口被环境变量或调用方显式锁定时才写入 MCP_CENTER_UI_PORT，避免覆盖 config.json。 */
  forceUiPort?: boolean
  workspace?: string
  platform?: NodeJS.Platform
  home?: string
}

export function buildServerEnv(options: ServerEnvOptions): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...options.baseEnv,
    MCP_CENTER_UI_DIST: options.paths.webDist,
    MCP_CENTER_RELAY_ENTRY: options.paths.workerEntry
  }

  const enrichedPath = buildDesktopPath(options.baseEnv.PATH, options.platform, options.home)
  if (enrichedPath) env.PATH = enrichedPath

  if (options.forceUiPort && options.uiPort) {
    env.MCP_CENTER_UI_PORT = String(options.uiPort)
  } else {
    delete env.MCP_CENTER_UI_PORT
  }

  if (options.workspace) env.MCP_CENTER_WORKSPACE = options.workspace
  return env
}

export interface ManagedProcess {
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  on: (event: 'exit', listener: (code: number) => void) => void
  once: (event: 'exit', listener: (code: number) => void) => void
  postMessage?: (message: unknown) => void
  kill: () => boolean
}

export interface ServerManagerOptions {
  paths: RuntimePaths
  launch: (entry: string, args: string[], env: NodeJS.ProcessEnv) => ManagedProcess
  probe: (origin: string) => Promise<boolean>
  uiPort?: number
  workspace?: string
  configFile?: string
  startTimeoutMs?: number
  stopTimeoutMs?: number
  onLog?: (line: string) => void
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 托管本地 @iss-ai/mcp-center-server 后台进程：
 * - 如果目标端口已有运行中的控制台服务，直接复用；
 * - 否则通过 Electron utilityProcess 拉起，不依赖系统 Node。
 */
export class DesktopServerManager {
  private proc?: ManagedProcess
  private stopping = false
  private lastLogs: string[] = []
  private _uiPort = 8899
  private _pinned = false

  constructor(private readonly options: ServerManagerOptions) {
    this.refreshTargetPort()
  }

  get uiPort(): number {
    return this._uiPort
  }

  get origin(): string {
    return `http://127.0.0.1:${this._uiPort}`
  }

  get owned(): boolean {
    return Boolean(this.proc)
  }

  get recentLogs(): string {
    return this.lastLogs.join('\n')
  }

  private refreshTargetPort(): void {
    const resolved = resolveConfiguredUiPort({
      explicitPort: this.options.uiPort,
      configFile: this.options.configFile
    })
    this._uiPort = resolved.port
    this._pinned = resolved.pinned
  }

  async ensureStarted(): Promise<string> {
    this.refreshTargetPort()
    if (await this.options.probe(this.origin)) {
      return this.origin
    }

    if (!fs.existsSync(this.options.paths.serverEntry)) {
      throw new Error(`未找到服务端入口：${this.options.paths.serverEntry}，请先执行 pnpm run build`)
    }

    this.stopping = false
    this.lastLogs = []
    const env = buildServerEnv({
      baseEnv: process.env,
      paths: this.options.paths,
      uiPort: this._uiPort,
      forceUiPort: this._pinned,
      workspace: this.options.workspace
    })

    const proc = this.options.launch(this.options.paths.serverEntry, ['--no-stdio'], env)
    this.proc = proc

    const record = (chunk: Buffer | string) => {
      const text = String(chunk).trimEnd()
      if (!text) return
      for (const line of text.split(/\r?\n/)) {
        this.lastLogs.push(line)
        if (this.lastLogs.length > 40) this.lastLogs.shift()
        this.options.onLog?.(line)
      }
    }
    proc.stdout?.on('data', record)
    proc.stderr?.on('data', record)

    let exitError: string | undefined
    proc.on('exit', (code) => {
      if (this.proc === proc) this.proc = undefined
      if (!this.stopping) {
        exitError = `本地服务提前退出（code ${code ?? 0}）`
      }
    })

    const timeoutMs = this.options.startTimeoutMs ?? 15_000
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (exitError) {
        throw new Error(`${exitError}${this.recentLogs ? `\n${this.recentLogs}` : ''}`)
      }
      if (await this.options.probe(this.origin)) {
        return this.origin
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) break
      await sleep(Math.min(250, remaining))
    }

    if (exitError) {
      throw new Error(`${exitError}${this.recentLogs ? `\n${this.recentLogs}` : ''}`)
    }

    const logs = this.recentLogs
    await this.stop()
    throw new Error(`等待本地控制台 ${this.origin} 启动超时${logs ? `\n${logs}` : ''}`)
  }

  async restart(): Promise<string> {
    await this.stop()
    return this.ensureStarted()
  }

  async stop(): Promise<void> {
    const proc = this.proc
    if (!proc) return
    this.stopping = true
    this.proc = undefined

    const stopTimeoutMs = this.options.stopTimeoutMs ?? 3000

    if (typeof proc.postMessage === 'function') {
      const exitedGracefully = await new Promise<boolean>((resolve) => {
        let settled = false
        const finish = (exited: boolean) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(exited)
        }
        const timer = setTimeout(() => finish(false), stopTimeoutMs)
        proc.once('exit', () => finish(true))
        try {
          proc.postMessage!({ type: 'shutdown' })
        } catch {
          finish(false)
        }
      })
      if (exitedGracefully) return
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => resolve(), Math.min(stopTimeoutMs, 1000))
      proc.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      try {
        proc.kill()
      } catch {
        clearTimeout(timer)
        resolve()
      }
    })
  }
}
