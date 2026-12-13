import crypto from 'node:crypto'
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { z } from 'zod'
import type { ShellJob } from '@iss-ai/mcp-center-shared'
import type { McpDeps, ToolRegistrar } from '@iss-ai/mcp-center-mcp-kit'
import {
  OutputBuffer,
  fail,
  json,
  killJobTree,
  ok,
  realPathFor,
  relativeTo,
  runShell
} from '@iss-ai/mcp-center-mcp-kit'

const OUTPUT_PREVIEW_CHARS = 2_000

function previewOutput(text: string): string | undefined {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  return trimmed.length > OUTPUT_PREVIEW_CHARS ? `${trimmed.slice(0, OUTPUT_PREVIEW_CHARS)}…` : trimmed
}

/** 命令执行：前台直接跑，后台任务进共享的任务表供后续查询与终止，并按日期写入 JSON 历史。 */
export function registerShellTools({ register }: ToolRegistrar, deps: McpDeps): void {
  const workspace = () => deps.workspace()

  register(
    'sh_run',
    '执行终端命令（macOS/Linux 用系统 sh，Windows 用 cmd.exe）；危险命令会被策略拒绝，未知命令会先请求人工审批',
    {
      command: z.string().describe('完整命令行，例如 git status'),
      cwd: z.string().optional().describe('执行目录，默认工作区'),
      timeoutMs: z.number().int().min(1000).max(600000).optional(),
      background: z.boolean().optional().describe('是否作为后台任务运行')
    },
    'execute',
    async (args) => {
      const cwd = realPathFor((args.cwd as string) ?? '.', workspace())
      const command = String(args.command ?? '').trim()
      // 一次判定同时覆盖「在哪个目录跑」与「跑什么」，跨工作区目录只需一次审批。
      await deps.authorize({
        operation: 'execute',
        cwd,
        command,
        targetPath: cwd,
        tool: 'sh_run',
        serverId: deps.serverId
      })

      if (!fs.existsSync(cwd)) {
        return fail(`执行目录不存在：${cwd}（请检查 cwd 参数或「系统设置 → 工作区与授权目录」）`)
      }
      if (!fs.statSync(cwd).isDirectory()) {
        return fail(`执行目录不是文件夹：${cwd}`)
      }

      if (args.background) {
        return startBackgroundJob(deps, command, cwd)
      }

      const startedAt = new Date().toISOString()
      const startMs = Date.now()
      const timeoutMs = Number(args.timeoutMs ?? deps.shellTimeoutMs())
      const result = await runShell(command, cwd, timeoutMs, deps.maxOutputChars())
      const durationMs = Date.now() - startMs
      const status = result.timedOut ? `超时（${timeoutMs}ms，进程已终止）` : `exit: ${result.code ?? 'signal'}`
      const combined = [result.stdout, result.stderr].filter(Boolean).join('\n')

      deps.recordCommand?.({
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
        `cwd: ${relativeTo(workspace(), cwd)}`,
        status,
        result.stdout ? `\n--- stdout ---\n${result.stdout}` : '',
        result.stderr ? `\n--- stderr ---\n${result.stderr}` : ''
      ]
        .filter(Boolean)
        .join('\n')

      const failed = result.timedOut || result.code !== 0
      return failed ? fail(output) : ok(output)
    }
  )

  register('sh_job_list', '列出后台任务及状态', {}, 'read', async () => {
    return ok(
      json(
        [...deps.jobs.values()].map((job) => ({
          id: job.id,
          command: job.command,
          status: job.status,
          exitCode: job.exitCode,
          startedAt: job.startedAt
        }))
      )
    )
  })

  register(
    'sh_job_output',
    '查看后台任务输出，可选终止任务',
    {
      jobId: z.string().describe('后台任务 ID'),
      kill: z.boolean().optional().describe('是否终止任务（POSIX 发 SIGTERM，Windows 用 taskkill /T 杀进程树）')
    },
    'read',
    async (args) => {
      const job = deps.jobs.get(String(args.jobId ?? ''))
      if (!job) return fail('后台任务不存在')
      if (args.kill && job.status === 'running' && job.pid) {
        await deps.authorize({
          operation: 'execute',
          cwd: job.cwd,
          command: `kill ${job.id}`,
          targetPath: job.cwd,
          tool: 'sh_job_output',
          serverId: deps.serverId
        })
        try {
          // 后台任务是以新进程组启动的（detached），统一通过 killJobTree 终止整棵进程树。
          killJobTree(job.pid)
        } catch (error) {
          return fail(`终止失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return ok(
        json({
          id: job.id,
          command: job.command,
          status: job.status,
          exitCode: job.exitCode,
          output: job.truncated
            ? `${job.output}\n…[输出被截断，原始长度 ${job.outputChars ?? job.output.length} 字符]`
            : job.output
        })
      )
    }
  )
}

function startBackgroundJob(deps: McpDeps, command: string, cwd: string) {
  const MAX_JOBS = 30
  if (deps.jobs.size >= MAX_JOBS) {
    const finished = [...deps.jobs.values()].find((item) => item.status !== 'running')
    if (!finished) {
      return fail(`后台任务已达上限（${MAX_JOBS} 个且都在运行），请先用 sh_job_output 终止不再需要的任务`)
    }
    deps.jobs.delete(finished.id)
  }

  const id = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const startedAt = new Date().toISOString()
  const startMs = Date.now()
  const job: ShellJob = {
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
    deps.recordCommand?.({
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

  const collector = new OutputBuffer(deps.maxOutputChars())
  const appendText = (text: string) => {
    collector.append(text)
    job.output = collector.value
    job.outputChars = collector.received
    job.truncated = collector.truncated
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

  deps.jobs.set(id, job)
  syncRecord()

  return ok(json({ id, status: job.status, command, hint: '使用 sh_job_output 查看进度' }))
}
