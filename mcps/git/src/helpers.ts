import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

interface CappedBuffer {
  text: string
  total: number
  truncated: boolean
}

export function resolvePath(input: string | undefined, workspace: string): string {
  const trimmed = (input ?? '.').trim()
  if (!trimmed) return workspace
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2))
  }
  return path.resolve(workspace, trimmed)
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

export function execGit(args: string[], cwd: string, timeoutMs: number, maxOutputChars: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, windowsHide: true })
    const stdout: CappedBuffer = { text: '', total: 0, truncated: false }
    const stderr: CappedBuffer = { text: '', total: 0, truncated: false }
    let timedOut = false
    let settled = false

    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error(`git ${args[0]} 执行超时（${timeoutMs}ms）`))
        return
      }
      const out = formatCapped(stdout)
      const err = formatCapped(stderr)
      if (code !== 0) {
        reject(new Error(err || out || `git 退出码 ${code}`))
        return
      }
      resolve(out)
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGTERM')
      } catch {
        // 忽略已退出进程的信号异常
      }
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => appendCapped(stdout, chunk.toString('utf8'), maxOutputChars))
    child.stderr?.on('data', (chunk: Buffer) => appendCapped(stderr, chunk.toString('utf8'), maxOutputChars))
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => finish(code))
  })
}
