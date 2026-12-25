import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface ExecOptions {
  stdin?: string
  timeoutMs?: number
  maxOutputBytes?: number
  label?: string
}

export interface MacOsRunner {
  exec(cmd: string, args: string[], opts?: ExecOptions): Promise<string>
  runAppleScript(script: string, opts?: ExecOptions): Promise<string>
  runJxa(script: string, opts?: ExecOptions): Promise<string>
}

export interface MacOsContext {
  workspace?: string
  timeoutMs?: number
  maxOutputChars?: number
  runner?: MacOsRunner
}

const DEFAULT_OUTPUT_BYTES = 4 * 1024 * 1024
const SIGKILL_GRACE_MS = 2_000

function assertMacOS(): void {
  if (process.platform !== 'darwin') {
    throw new Error('macOS 系统工具集仅支持 macOS（darwin）平台')
  }
}

function spawnExec(cmd: string, args: string[], opts: ExecOptions = {}): Promise<string> {
  assertMacOS()
  const timeoutMs = opts.timeoutMs ?? 25_000
  const maxOutputBytes = opts.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES

  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(cmd, args, {
        detached: true,
        stdio: [opts.stdin !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe']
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
        // already exited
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
        settle(new Error(`${opts.label ?? cmd} 输出超过上限（${maxOutputBytes} bytes）`))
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
        settle(new Error(`${opts.label ?? cmd} 执行超时（${timeoutMs}ms）`))
        return
      }
      if (code !== 0) {
        if (/not authorized|(-1743)/i.test(stderr)) {
          settle(
            new Error(
              `${opts.label ?? cmd} 权限被拒绝（-1743）。请在「系统设置 > 隐私与安全性 > 自动化 / 辅助功能 / 屏幕录制」中授权。`
            )
          )
          return
        }
        settle(new Error(stderr || `${opts.label ?? cmd} 执行失败（code=${code}）`))
        return
      }
      settle(null, Buffer.concat(stdoutChunks).toString('utf8'))
    })

    if (opts.stdin !== undefined && child.stdin) {
      child.stdin.end(opts.stdin, 'utf8')
    }
  })
}

export const defaultMacOsRunner: MacOsRunner = {
  exec(cmd: string, args: string[], opts: ExecOptions = {}): Promise<string> {
    return spawnExec(cmd, args, opts)
  },
  runAppleScript(script: string, opts: ExecOptions = {}): Promise<string> {
    return spawnExec('/usr/bin/osascript', ['-'], { ...opts, stdin: script })
  },
  runJxa(script: string, opts: ExecOptions = {}): Promise<string> {
    return spawnExec('/usr/bin/osascript', ['-l', 'JavaScript', '-'], { ...opts, stdin: script })
  }
}

export function getRunner(ctx: MacOsContext = {}): MacOsRunner {
  return ctx.runner ?? defaultMacOsRunner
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

export type MacOsLane = 'vision' | 'system-events' | 'media'

const laneQueues = new Map<MacOsLane, Promise<void>>()

export async function runMacOsLane<T>(lane: MacOsLane, fn: () => Promise<T>): Promise<T> {
  const prev = laneQueues.get(lane) ?? Promise.resolve()
  let release!: () => void
  const next = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = prev.then(() => next)
  laneQueues.set(lane, tail)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (laneQueues.get(lane) === tail) {
      laneQueues.delete(lane)
    }
  }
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
  if (!trimmed) throw new Error('路径不能为空')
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
    throw new Error(`文件或目录不存在：${resolved}`)
  }
  return realTarget
}

export interface InputFileSpec {
  file?: string
  base64?: string
  mimeType?: string
}

const MAX_BASE64_BYTES = 20 * 1024 * 1024

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/tiff': 'tiff',
  'image/bmp': 'bmp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'application/pdf': 'pdf'
}

export function extToMimeType(ext: string): string {
  const clean = ext.replace(/^\./, '').toLowerCase()
  switch (clean) {
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'webp':
      return 'image/webp'
    case 'gif':
      return 'image/gif'
    case 'tiff':
    case 'tif':
      return 'image/tiff'
    case 'bmp':
      return 'image/bmp'
    case 'heic':
      return 'image/heic'
    case 'heif':
      return 'image/heif'
    case 'pdf':
      return 'application/pdf'
    default:
      return 'application/octet-stream'
  }
}

function sniffExtFromBuffer(buf: Buffer): string | undefined {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg'
  if (buf.length >= 6 && buf.subarray(0, 6).toString('ascii').startsWith('GIF8')) return 'gif'
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'webp'
  if (
    buf.length >= 4 &&
    ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
      (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a))
  )
    return 'tiff'
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'bmp'
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') return 'pdf'
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii')
    if (/^(heic|heix|hevc|hevx|mif1|msf1)$/i.test(brand)) return 'heic'
  }
  return undefined
}

export function decodeBase64Input(
  raw: string,
  explicitMime?: string
): { buffer: Buffer; mimeType?: string; ext?: string } {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('base64 内容不能为空')

  let dataUriMime: string | undefined
  let payload = trimmed
  const match = /^data:([^;,]+)?;base64,(.*)$/is.exec(trimmed)
  if (match) {
    dataUriMime = match[1]?.trim().toLowerCase()
    payload = match[2] ?? ''
  }

  const normalized = payload.replace(/\s+/g, '')
  if (!normalized || !/^[A-Za-z0-9+/=_-]+$/.test(normalized)) {
    throw new Error('base64 内容格式非法')
  }
  const stdBase64 = normalized.replace(/-/g, '+').replace(/_/g, '/')
  const estimatedBytes = Math.floor((stdBase64.length * 3) / 4)
  if (estimatedBytes > MAX_BASE64_BYTES) {
    throw new Error(`base64 解码体积超过上限（最大 ${Math.round(MAX_BASE64_BYTES / 1024 / 1024)}MB）`)
  }

  const buffer = Buffer.from(stdBase64, 'base64')
  if (buffer.length === 0) throw new Error('base64 解码结果为空')
  if (buffer.length > MAX_BASE64_BYTES) {
    throw new Error(`base64 解码体积超过上限（最大 ${Math.round(MAX_BASE64_BYTES / 1024 / 1024)}MB）`)
  }

  const mimeType = explicitMime?.trim().toLowerCase() || dataUriMime || undefined
  const ext = (mimeType ? MIME_TO_EXT[mimeType] : undefined) ?? sniffExtFromBuffer(buffer)
  return { buffer, mimeType: mimeType ?? (ext ? extToMimeType(ext) : undefined), ext }
}

export async function withInputFile<T>(
  input: InputFileSpec,
  ctx: MacOsContext,
  fn: (filePath: string, meta: { isTemp: boolean; mimeType?: string; byteLength?: number }) => Promise<T>,
  opts: { defaultExt?: string } = {}
): Promise<T> {
  const hasFile = typeof input.file === 'string' && input.file.trim().length > 0
  const hasBase64 = typeof input.base64 === 'string' && input.base64.trim().length > 0

  if (hasFile) {
    const resolved = resolveLocalPath(input.file!, { workspace: ctx.workspace, mustExist: true })
    return fn(resolved, { isTemp: false })
  }

  if (!hasBase64) {
    throw new Error('请提供 file（本地路径）或 base64（文件 Base64 内容）')
  }

  const { buffer, mimeType, ext } = decodeBase64Input(input.base64!, input.mimeType)
  const finalExt = ext ?? opts.defaultExt ?? 'bin'
  const tempPath = path.join(
    os.tmpdir(),
    `mcp-macos-input-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${finalExt}`
  )
  fs.writeFileSync(tempPath, buffer)
  try {
    return await fn(tempPath, { isTemp: true, mimeType, byteLength: buffer.length })
  } finally {
    try {
      fs.rmSync(tempPath, { force: true })
    } catch {
      // ignore cleanup errors
    }
  }
}

export function readFileAsBase64(
  filePath: string,
  mimeType?: string
): { mimeType: string; base64: string; dataUri: string; byteLength: number } {
  const buf = fs.readFileSync(filePath)
  const resolvedMime = mimeType ?? extToMimeType(path.extname(filePath))
  const base64 = buf.toString('base64')
  return {
    mimeType: resolvedMime,
    base64,
    dataUri: `data:${resolvedMime};base64,${base64}`,
    byteLength: buf.length
  }
}
