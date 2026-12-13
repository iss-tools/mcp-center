import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import type { BackgroundJobStartResult, ShellContext, ShellJobRecord } from './types.js'

interface CappedBuffer {
  text: string
  total: number
  truncated: boolean
}

export const DEFAULT_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_OUTPUT_CHARS = 30_000
export const OUTPUT_PREVIEW_CHARS = 2_000
const MAX_JOBS = 30

export function resolvePath(input: string | undefined, workspace: string): string {
  const trimmed = (input ?? '.').trim()
  if (!trimmed) return workspace
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2))
  }
  return path.resolve(workspace, trimmed)
}

export function relativeToWorkspace(workspace: string, target: string): string {
  const rel = path.relative(workspace, target)
  return rel === '' ? '.' : rel
}

export function previewOutput(text: string): string | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  return trimmed.length > OUTPUT_PREVIEW_CHARS ? `${trimmed.slice(0, OUTPUT_PREVIEW_CHARS)}…` : trimmed
}

function appendCapped(buffer: CappedBuffer, chunk: string, limit: number): void {
  buffer.total += chunk.length
  if (buffer.text.length >= limit) {
    buffer.truncated = true
    return
  }
  const remaining = limit - buffer.text.length
  if (chunk.length > remaining) {
    buffer.text += chunk.slice(0, remaining)
    buffer.truncated = true
  } else {
    buffer.text += chunk
  }
}

function formatCapped(buffer: CappedBuffer): string {
  return buffer.truncated ? `${buffer.text}\n…[输出被截断，原始长度 ${buffer.total} 字符]` : buffer.text
}

export function killProcessTree(pid: number): void {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    return
  }
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      return
    }
  }
  setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // 进程已退出
      }
    }
  }, 1500).unref?.()
}

function terminateChild(child: ChildProcess): void {
  if (child.pid) {
    killProcessTree(child.pid)
    return
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // 进程已退出
  }
}

export function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  maxOutputChars: number
): Promise<{ stdout: string; stderr: string; code: number | null; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [], {
      cwd,
      shell: true,
      detached: process.platform !== 'win32',
      windowsHide: true
    })
    const stdout: CappedBuffer = { text: '', total: 0, truncated: false }
    const stderr: CappedBuffer = { text: '', total: 0, truncated: false }
    let settled = false
    let timedOut = false
    let hardTimer: NodeJS.Timeout | undefined

    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (hardTimer) clearTimeout(hardTimer)
      resolve({ stdout: formatCapped(stdout), stderr: formatCapped(stderr), code, timedOut })
    }

    const timer = setTimeout(() => {
      timedOut = true
      terminateChild(child)
      hardTimer = setTimeout(() => finish(null), 8000)
      hardTimer.unref?.()
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => appendCapped(stdout, chunk.toString('utf8'), maxOutputChars))
    child.stderr?.on('data', (chunk: Buffer) => appendCapped(stderr, chunk.toString('utf8'), maxOutputChars))
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (hardTimer) clearTimeout(hardTimer)
      reject(error)
    })
    child.on('close', (code) => finish(code))
  })
}

export function launchBackgroundJob(command: string, cwd: string, ctx: ShellContext): BackgroundJobStartResult {
  if (ctx.jobs.size >= MAX_JOBS) {
    const finished = [...ctx.jobs.values()].find((item) => item.status !== 'running')
    if (!finished) {
      throw new Error(`后台任务已达上限（${MAX_JOBS} 个且都在运行），请先用 sh_job_output 终止不再需要的任务`)
    }
    ctx.jobs.delete(finished.id)
  }

  const id = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const startedAt = new Date().toISOString()
  const startMs = Date.now()
  const maxOutputChars = ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS
  const job: ShellJobRecord = {
    id,
    command,
    cwd,
    startedAt,
    status: 'running',
    output: '',
    outputChars: 0,
    truncated: false
  }

  const child = spawn(command, {
    cwd,
    shell: true,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })
  job.pid = child.pid

  const syncRecord = () => {
    ctx.recordCommand?.({
      id: job.id,
      time: job.startedAt,
      updatedAt: new Date().toISOString(),
      command: job.command,
      cwd: job.cwd,
      mode: 'background',
      status: job.status,
      exitCode: job.exitCode,
      durationMs: Date.now() - startMs,
      pid: job.pid,
      outputPreview: previewOutput(job.output),
      truncated: job.truncated || job.output.length > OUTPUT_PREVIEW_CHARS
    })
  }

  const buffer: CappedBuffer = { text: '', total: 0, truncated: false }
  const appendText = (text: string) => {
    appendCapped(buffer, text, maxOutputChars)
    job.output = buffer.text
    job.outputChars = buffer.total
    job.truncated = buffer.truncated
  }
  const append = (chunk: Buffer) => appendText(chunk.toString('utf8'))

  child.stdout?.on('data', append)
  child.stderr?.on('data', append)
  child.on('close', (code) => {
    job.status = code === 0 ? 'done' : 'failed'
    job.exitCode = code
    syncRecord()
  })
  child.on('error', (error) => {
    job.status = 'failed'
    appendText(`\n${error.message}`)
    syncRecord()
  })
  child.unref()

  ctx.jobs.set(id, job)
  syncRecord()

  return { id, status: job.status, command, hint: '使用 sh_job_output 查看进度' }
}
