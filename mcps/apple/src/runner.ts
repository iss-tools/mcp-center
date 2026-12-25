import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface ScriptRunOptions {
  timeoutMs?: number
  maxOutputBytes?: number
  appName?: string
  timeoutHint?: string
}

export interface AppleRunner {
  runAppleScript(script: string, opts?: ScriptRunOptions): Promise<string>
  runJxa(script: string, opts?: ScriptRunOptions): Promise<string>
  runMdfind(query: string, opts?: ScriptRunOptions): Promise<string[]>
}

export interface AppleContext {
  workspace?: string
  timeoutMs?: number
  maxOutputChars?: number
  runner?: AppleRunner
}

export interface OperationProfile {
  name: string
  lane: string
  timeoutMs: number
  queueTimeoutMs: number
  maxOutputBytes: number
}

const DEFAULT_OUTPUT_BYTES = 2 * 1024 * 1024
const LARGE_OUTPUT_BYTES = 8 * 1024 * 1024
const SIGKILL_GRACE_MS = 2_000

export const OPERATION_PROFILES: Record<string, OperationProfile> = {
  numbers: {
    name: 'numbers',
    lane: 'numbers',
    timeoutMs: 30_000,
    queueTimeoutMs: 15_000,
    maxOutputBytes: LARGE_OUTPUT_BYTES
  },
  pages: {
    name: 'pages',
    lane: 'pages',
    timeoutMs: 30_000,
    queueTimeoutMs: 15_000,
    maxOutputBytes: LARGE_OUTPUT_BYTES
  },
  keynote: {
    name: 'keynote',
    lane: 'keynote',
    timeoutMs: 30_000,
    queueTimeoutMs: 15_000,
    maxOutputBytes: LARGE_OUTPUT_BYTES
  },
  notes: {
    name: 'notes',
    lane: 'notes',
    timeoutMs: 20_000,
    queueTimeoutMs: 15_000,
    maxOutputBytes: DEFAULT_OUTPUT_BYTES
  },
  mailMetadata: {
    name: 'mail.metadata',
    lane: 'mail',
    timeoutMs: 15_000,
    queueTimeoutMs: 10_000,
    maxOutputBytes: DEFAULT_OUTPUT_BYTES
  },
  mailScan: {
    name: 'mail.scan',
    lane: 'mail',
    timeoutMs: 30_000,
    queueTimeoutMs: 10_000,
    maxOutputBytes: DEFAULT_OUTPUT_BYTES
  },
  mailWrite: {
    name: 'mail.write',
    lane: 'mail',
    timeoutMs: 20_000,
    queueTimeoutMs: 10_000,
    maxOutputBytes: DEFAULT_OUTPUT_BYTES
  },
  calendar: {
    name: 'calendar',
    lane: 'calendar',
    timeoutMs: 20_000,
    queueTimeoutMs: 15_000,
    maxOutputBytes: DEFAULT_OUTPUT_BYTES
  },
  reminders: {
    name: 'reminders',
    lane: 'reminders',
    timeoutMs: 20_000,
    queueTimeoutMs: 15_000,
    maxOutputBytes: DEFAULT_OUTPUT_BYTES
  },
  contacts: {
    name: 'contacts',
    lane: 'contacts',
    timeoutMs: 20_000,
    queueTimeoutMs: 15_000,
    maxOutputBytes: DEFAULT_OUTPUT_BYTES
  },
  spotlight: {
    name: 'spotlight',
    lane: 'spotlight',
    timeoutMs: 15_000,
    queueTimeoutMs: 10_000,
    maxOutputBytes: DEFAULT_OUTPUT_BYTES
  }
}

interface Waiter {
  timer: NodeJS.Timeout
  resolve: () => void
  reject: (err: Error) => void
}

interface LaneState {
  running: boolean
  queue: Waiter[]
}

const laneStates = new Map<string, LaneState>()

function acquireLane(profile: OperationProfile): Promise<() => void> {
  const state = laneStates.get(profile.lane) ?? { running: false, queue: [] }
  laneStates.set(profile.lane, state)

  if (!state.running) {
    state.running = true
    return Promise.resolve(() => releaseLane(profile.lane))
  }

  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      timer: setTimeout(() => {
        const idx = state.queue.indexOf(waiter)
        if (idx >= 0) state.queue.splice(idx, 1)
        reject(new Error(`${profile.lane} 当前正在执行其他操作，请稍后重试`))
      }, profile.queueTimeoutMs),
      resolve: () => {
        clearTimeout(waiter.timer)
        resolve(() => releaseLane(profile.lane))
      },
      reject
    }
    waiter.timer.unref()
    state.queue.push(waiter)
  })
}

function releaseLane(lane: string): void {
  const state = laneStates.get(lane)
  if (!state) return
  const next = state.queue.shift()
  if (next) {
    next.resolve()
    return
  }
  state.running = false
}

export async function runInLane<T>(profile: OperationProfile, fn: () => Promise<T>): Promise<T> {
  const release = await acquireLane(profile)
  try {
    return await fn()
  } finally {
    release()
  }
}

function assertMacOS(): void {
  if (process.platform !== 'darwin') {
    throw new Error('Apple 应用工具集仅支持 macOS（darwin）系统')
  }
}

function spawnCommand(
  cmd: string,
  args: string[],
  stdinText: string | undefined,
  opts: ScriptRunOptions
): Promise<string> {
  assertMacOS()
  const timeoutMs = opts.timeoutMs ?? 25_000
  const maxOutputBytes = opts.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES

  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(cmd, args, {
        detached: true,
        stdio: [stdinText !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe']
      })
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)))
      return
    }

    const pid = child.pid
    if (!pid) {
      reject(new Error(`启动命令失败：${cmd}`))
      return
    }

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let totalBytes = 0
    let settled = false
    let timedOut = false
    let escalated = false
    let killTimer: NodeJS.Timeout | undefined

    const killGroup = (signal: NodeJS.Signals) => {
      try {
        process.kill(-pid, signal)
      } catch {
        // 进程组已退出
      }
    }

    const escalate = () => {
      if (escalated) return
      escalated = true
      killGroup('SIGTERM')
      killTimer = setTimeout(() => killGroup('SIGKILL'), SIGKILL_GRACE_MS)
      killTimer.unref()
    }

    const settle = (err: Error | null, output?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!escalated && killTimer) clearTimeout(killTimer)
      if (err) reject(err)
      else resolve(output ?? '')
    }

    const timer = setTimeout(() => {
      timedOut = true
      escalate()
    }, timeoutMs)
    timer.unref()

    child.stdout?.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length
      if (totalBytes > maxOutputBytes) {
        escalate()
        settle(new Error(`${opts.appName ?? cmd} 输出超过上限（${maxOutputBytes} bytes）`))
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk)
    })

    child.on('error', (err) => settle(err))

    child.on('close', (code) => {
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim()
      if (timedOut) {
        const hint = opts.timeoutHint ? ` ${opts.timeoutHint}` : ''
        settle(new Error(`${opts.appName ?? cmd} 执行超时（${timeoutMs}ms）。${hint}`.trim()))
        return
      }
      if (code !== 0) {
        const appLabel = opts.appName ? `${opts.appName} ` : ''
        if (/not authorized|(-1743)/i.test(stderr)) {
          settle(
            new Error(
              `${appLabel}自动化权限被拒绝（-1743）。请在「系统设置 > 隐私与安全性 > 自动化」中允许当前进程控制 ${opts.appName ?? '目标应用'}。`
            )
          )
          return
        }
        settle(new Error(stderr || `${appLabel}命令退出异常（code=${code}）`))
        return
      }
      settle(null, Buffer.concat(stdoutChunks).toString('utf8').trim())
    })

    if (stdinText !== undefined && child.stdin) {
      child.stdin.end(stdinText, 'utf8')
    }
  })
}

export const defaultAppleRunner: AppleRunner = {
  runAppleScript(script: string, opts: ScriptRunOptions = {}): Promise<string> {
    return spawnCommand('/usr/bin/osascript', ['-'], script, opts)
  },
  runJxa(script: string, opts: ScriptRunOptions = {}): Promise<string> {
    return spawnCommand('/usr/bin/osascript', ['-l', 'JavaScript', '-'], script, opts)
  },
  async runMdfind(query: string, opts: ScriptRunOptions = {}): Promise<string[]> {
    const out = await spawnCommand('/usr/bin/mdfind', [query], undefined, opts)
    if (!out) return []
    return out
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  }
}

export function getRunner(ctx: AppleContext = {}): AppleRunner {
  return ctx.runner ?? defaultAppleRunner
}

export function escapeAppleScript(str: string): string {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r\n/g, '" & (ASCII character 13) & (ASCII character 10) & "')
    .replace(/\n/g, '" & (ASCII character 10) & "')
    .replace(/\r/g, '" & (ASCII character 13) & "')
    .replace(/\t/g, '" & (ASCII character 9) & "')
}

export function escapeJxa(str: string): string {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/\0/g, '')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

export interface CellRange {
  startRow: number
  startCol: number
  endRow: number
  endCol: number
}

function parseA1Cell(cell: string): { row: number; col: number } {
  const match = cell
    .trim()
    .toUpperCase()
    .match(/^([A-Z]+)(\d+)$/)
  if (!match) {
    throw new Error(`无效的单元格坐标：${cell}（示例：A1 或 A1:D20）`)
  }
  const colStr = match[1]!
  const rowNum = Number.parseInt(match[2]!, 10)
  if (!Number.isFinite(rowNum) || rowNum < 1) {
    throw new Error(`无效的行号：${cell}`)
  }
  let col = 0
  for (let i = 0; i < colStr.length; i += 1) {
    col = col * 26 + (colStr.charCodeAt(i) - 65) + 1
  }
  return { row: rowNum - 1, col: col - 1 }
}

export function parseA1Range(range: string): CellRange {
  const parts = range.trim().toUpperCase().split(':')
  const start = parseA1Cell(parts[0] ?? '')
  const end = parts.length > 1 ? parseA1Cell(parts[1] ?? '') : start
  if (end.row < start.row || end.col < start.col) {
    throw new Error(`无效的单元格范围：${range}`)
  }
  return { startRow: start.row, startCol: start.col, endRow: end.row, endCol: end.col }
}

function resolveRealPath(target: string): string {
  try {
    return fs.realpathSync(target)
  } catch {
    const missing: string[] = []
    let cur = target
    while (true) {
      const parent = path.dirname(cur)
      if (parent === cur) return target
      missing.unshift(path.basename(cur))
      cur = parent
      try {
        return path.join(fs.realpathSync(cur), ...missing)
      } catch {
        // continue walking up to the nearest existing ancestor
      }
    }
  }
}

export function resolveLocalPath(rawPath: string, opts: { workspace?: string; mustExist?: boolean } = {}): string {
  const trimmed = rawPath.trim()
  if (!trimmed) throw new Error('文件路径不能为空')
  const expanded = trimmed.startsWith('~/')
    ? path.join(os.homedir(), trimmed.slice(2))
    : trimmed === '~'
      ? os.homedir()
      : trimmed
  const resolved = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(opts.workspace ?? os.homedir(), expanded)

  const home = resolveRealPath(path.resolve(os.homedir()))
  const tmp = resolveRealPath(path.resolve(os.tmpdir()))
  const ws = opts.workspace ? resolveRealPath(path.resolve(opts.workspace)) : undefined
  const allowedRoots = [home, tmp, ...(ws ? [ws] : [])]
  const realTarget = resolveRealPath(resolved)
  const inAllowed = allowedRoots.some((root) => realTarget === root || realTarget.startsWith(`${root}${path.sep}`))
  if (!inAllowed) {
    throw new Error(`路径不在允许目录（用户主目录 / 临时目录 / 工作区）内：${resolved}`)
  }

  if (opts.mustExist !== false && !fs.existsSync(realTarget)) {
    throw new Error(`文件不存在：${resolved}`)
  }
  return realTarget
}

export function assertIsoDateRangeWithinDays(start: string, end: string, maxDays: number, toolName: string): void {
  const startMs = Date.parse(start)
  const endMs = Date.parse(end)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    throw new Error(`${toolName} 需要有效的 ISO 8601 日期格式（例如 2026-03-01 或 2026-03-01T00:00:00Z）`)
  }
  if (endMs < startMs) {
    throw new Error(`${toolName} 的结束时间 end 不能早于开始时间 start`)
  }
  const days = (endMs - startMs) / (1000 * 60 * 60 * 24)
  if (days > maxDays) {
    throw new Error(`${toolName} 查询跨度不能超过 ${maxDays} 天（当前 ${Math.ceil(days)} 天），请缩小时间范围`)
  }
}

export function sanitizeMdfindQuery(query: string): string {
  return query.replace(/['\\]/g, '').trim()
}

export function statSpotlightPaths(
  paths: string[],
  limit: number
): Array<{ path: string; name: string; size?: number; modified?: string }> {
  const out: Array<{ path: string; name: string; size?: number; modified?: string }> = []
  for (const p of paths.slice(0, limit)) {
    try {
      const st = fs.statSync(p)
      out.push({
        path: p,
        name: path.basename(p),
        size: st.size,
        modified: st.mtime.toISOString()
      })
    } catch {
      out.push({ path: p, name: path.basename(p) })
    }
  }
  return out
}
