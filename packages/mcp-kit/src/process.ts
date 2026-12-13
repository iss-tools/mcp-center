import { spawn, type ChildProcess } from 'node:child_process'
import { OutputBuffer } from './output.js'

export interface CommandResult {
  stdout: string
  stderr: string
  code: number | null
  timedOut: boolean
}

/**
 * Killing the shell alone leaves grandchildren running on Windows: cmd.exe dies,
 * the real process keeps the port. taskkill /T walks the whole tree.
 */
function terminateTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    return
  }
  const send = (signal: NodeJS.Signals) => {
    if (child.pid) {
      try {
        process.kill(-child.pid, signal)
        return
      } catch {
        // fall back to direct child signal
      }
    }
    try {
      child.kill(signal)
    } catch {
      // already gone
    }
  }
  send('SIGTERM')
  setTimeout(() => send('SIGKILL'), 1500).unref?.()
}

/**
 * Background jobs run detached, so the pid is also a process-group id.
 * Negative pid signals the whole group; positive pid would only hit the shell.
 */
export function killJobTree(pid: number): void {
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
        // already gone
      }
    }
  }, 1500).unref?.()
}

/**
 * Shared child-process runner for `sh_run` and the git tools.
 *
 * `OutputBuffer` keeps the first N chars and counts the rest, so the truncation
 * note is rendered once at the end instead of being spliced into the stream.
 * A hard timer after the timeout makes sure the promise settles even if the
 * child ignores SIGKILL and never emits `close`.
 */
function spawnCollect(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  maxOutputChars: number,
  shell: boolean
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      shell,
      detached: process.platform !== 'win32',
      windowsHide: true
    })
    const stdout = new OutputBuffer(maxOutputChars)
    const stderr = new OutputBuffer(maxOutputChars)
    let settled = false
    let timedOut = false
    let hardTimer: NodeJS.Timeout | undefined

    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (hardTimer) clearTimeout(hardTimer)
      resolve({ stdout: stdout.render(), stderr: stderr.render(), code, timedOut })
    }

    const timer = setTimeout(() => {
      timedOut = true
      terminateTree(child)
      hardTimer = setTimeout(() => finish(null), 8000)
      hardTimer.unref?.()
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => stdout.append(chunk.toString('utf8')))
    child.stderr?.on('data', (chunk: Buffer) => stderr.append(chunk.toString('utf8')))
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

export function runCommand(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  maxOutputChars: number
): Promise<CommandResult> {
  return spawnCollect(command, args, cwd, timeoutMs, maxOutputChars, false)
}

export function runShell(
  command: string,
  cwd: string,
  timeoutMs: number,
  maxOutputChars: number
): Promise<CommandResult> {
  return spawnCollect(command, [], cwd, timeoutMs, maxOutputChars, true)
}
