import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_TIMEOUT_MS,
  OUTPUT_PREVIEW_CHARS,
  killProcessTree,
  launchBackgroundJob,
  previewOutput,
  relativeToWorkspace,
  resolvePath,
  runShellCommand
} from './helpers.js'
import type {
  BackgroundJobStartResult,
  ShellContext,
  ShellJobKillResult,
  ShellJobOutputResult,
  ShellJobSummary,
  ShellJobWaitResult,
  ShellWhichResult
} from './types.js'

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return false
    if (process.platform === 'win32') return true
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function shWhich(args: { command: string }): Promise<ShellWhichResult> {
  const command = String(args.command ?? '').trim()
  if (!command) throw new Error('command 不能为空')

  const isWin = process.platform === 'win32'
  const pathext = isWin ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : ['']

  const tryCandidate = (base: string): string | undefined => {
    if (isExecutableFile(base)) return base
    if (isWin) {
      const lower = base.toLowerCase()
      for (const ext of pathext) {
        if (lower.endsWith(ext.toLowerCase())) continue
        const withExt = `${base}${ext}`
        if (isExecutableFile(withExt)) return withExt
      }
    }
    return undefined
  }

  if (command.includes('/') || command.includes('\\')) {
    const found = tryCandidate(path.resolve(command))
    return found ? { command, found: true, path: found } : { command, found: false }
  }

  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    const found = tryCandidate(path.join(dir, command))
    if (found) return { command, found: true, path: found }
  }
  return { command, found: false }
}

export async function shRun(
  args: { command: string; cwd?: string; timeoutMs?: number; background?: boolean },
  ctx: ShellContext
): Promise<string | BackgroundJobStartResult> {
  const cwd = resolvePath(args.cwd, ctx.workspace)
  const command = String(args.command ?? '').trim()

  if (!fs.existsSync(cwd)) {
    throw new Error(`执行目录不存在：${cwd}（请检查 cwd 参数或「系统设置 → 工作区与授权目录」）`)
  }
  if (!fs.statSync(cwd).isDirectory()) {
    throw new Error(`执行目录不是文件夹：${cwd}`)
  }

  if (args.background) {
    return launchBackgroundJob(command, cwd, ctx)
  }

  const startedAt = new Date().toISOString()
  const startMs = Date.now()
  const timeoutMs = Number(args.timeoutMs ?? ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const maxOutputChars = ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS
  const result = await runShellCommand(command, cwd, timeoutMs, maxOutputChars)
  const durationMs = Date.now() - startMs
  const status = result.timedOut ? `超时（${timeoutMs}ms，进程已终止）` : `exit: ${result.code ?? 'signal'}`
  const combined = [result.stdout, result.stderr].filter(Boolean).join('\n')

  ctx.recordCommand?.({
    id: `cmd-${crypto.randomUUID().slice(0, 12)}`,
    time: startedAt,
    updatedAt: new Date().toISOString(),
    command,
    cwd,
    mode: 'foreground',
    status: result.timedOut ? 'timeout' : result.code === 0 ? 'done' : 'failed',
    exitCode: result.code,
    durationMs,
    outputPreview: previewOutput(combined),
    truncated: combined.length > OUTPUT_PREVIEW_CHARS
  })

  const output = [
    `$ ${command}`,
    `cwd: ${relativeToWorkspace(ctx.workspace, cwd)}`,
    status,
    result.stdout ? `\n--- stdout ---\n${result.stdout}` : '',
    result.stderr ? `\n--- stderr ---\n${result.stderr}` : ''
  ]
    .filter(Boolean)
    .join('\n')

  if (result.timedOut || result.code !== 0) {
    throw new Error(output)
  }
  return output
}

export async function shJobList(_args: Record<string, never>, ctx: ShellContext): Promise<ShellJobSummary[]> {
  return [...ctx.jobs.values()].map((job) => ({
    id: job.id,
    command: job.command,
    status: job.status,
    exitCode: job.exitCode,
    startedAt: job.startedAt
  }))
}

export async function shJobOutput(args: { jobId: string }, ctx: ShellContext): Promise<ShellJobOutputResult> {
  const job = ctx.jobs.get(String(args.jobId ?? ''))
  if (!job) throw new Error('后台任务不存在')
  return {
    id: job.id,
    command: job.command,
    status: job.status,
    exitCode: job.exitCode,
    output: job.truncated
      ? `${job.output}\n…[输出被截断，原始长度 ${job.outputChars ?? job.output.length} 字符]`
      : job.output
  }
}

export async function shJobWait(
  args: { jobId: string; timeoutMs?: number },
  ctx: ShellContext
): Promise<ShellJobWaitResult> {
  const job = ctx.jobs.get(String(args.jobId ?? ''))
  if (!job) throw new Error('后台任务不存在')

  const timeoutMs = Math.max(100, Math.min(600_000, Number(args.timeoutMs ?? 30_000)))
  const deadline = Date.now() + timeoutMs
  while (job.status === 'running' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, Math.max(10, deadline - Date.now()))))
  }

  return {
    id: job.id,
    command: job.command,
    status: job.status,
    exitCode: job.exitCode,
    timedOut: job.status === 'running',
    output: job.truncated
      ? `${job.output}\n…[输出被截断，原始长度 ${job.outputChars ?? job.output.length} 字符]`
      : job.output
  }
}

export async function shJobKill(args: { jobId: string }, ctx: ShellContext): Promise<ShellJobKillResult> {
  const job = ctx.jobs.get(String(args.jobId ?? ''))
  if (!job) throw new Error('后台任务不存在')
  if (job.status !== 'running' || !job.pid) {
    return {
      id: job.id,
      command: job.command,
      status: job.status,
      exitCode: job.exitCode,
      killed: false,
      message: '任务已结束，无需终止'
    }
  }
  try {
    killProcessTree(job.pid)
  } catch (error) {
    throw new Error(`终止失败：${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  return {
    id: job.id,
    command: job.command,
    status: job.status,
    exitCode: job.exitCode,
    killed: true,
    message: '已发送终止信号'
  }
}
