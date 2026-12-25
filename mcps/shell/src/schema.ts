import { z } from 'zod'
import { shJobKill, shJobList, shJobOutput, shJobWait, shRun, shWhich } from './actions.js'

export const shWhichSchema = {
  name: 'sh_which',
  description: '检查指定命令是否存在及可执行文件路径（纯只读，不启动 Shell）',
  operation: 'read',
  shape: {
    command: z.string().min(1).describe('命令名，例如 node、pnpm、git、docker')
  },
  outputShape: {
    command: z.string(),
    found: z.boolean(),
    path: z.string().optional()
  }
} as const

export const shRunSchema = {
  name: 'sh_run',
  description:
    '执行终端命令（macOS/Linux 用系统 sh，Windows 用 cmd.exe）；危险命令会被策略拒绝，未知命令会先请求人工审批',
  operation: 'execute',
  shape: {
    command: z.string().describe('完整命令行，例如 git status'),
    cwd: z.string().optional().describe('执行目录，默认工作区'),
    timeoutMs: z.number().int().min(1000).max(600000).optional(),
    background: z.boolean().optional().describe('是否作为后台任务运行')
  }
} as const

export const shJobListSchema = {
  name: 'sh_job_list',
  description: '列出后台任务及状态',
  operation: 'read',
  shape: {}
} as const

export const shJobOutputSchema = {
  name: 'sh_job_output',
  description: '查看后台任务输出',
  operation: 'read',
  shape: {
    jobId: z.string().describe('后台任务 ID')
  },
  outputShape: {
    id: z.string(),
    command: z.string(),
    status: z.enum(['running', 'done', 'failed']),
    exitCode: z.number().int().nullable().optional(),
    output: z.string()
  }
} as const

export const shJobWaitSchema = {
  name: 'sh_job_wait',
  description: '等待后台任务结束或超时后返回状态与输出',
  operation: 'read',
  shape: {
    jobId: z.string().describe('后台任务 ID'),
    timeoutMs: z.number().int().min(100).max(600000).optional().describe('最长等待毫秒数，默认 30000')
  },
  outputShape: {
    id: z.string(),
    command: z.string(),
    status: z.enum(['running', 'done', 'failed']),
    exitCode: z.number().int().nullable().optional(),
    output: z.string(),
    timedOut: z.boolean()
  }
} as const

export const shJobKillSchema = {
  name: 'sh_job_kill',
  description: '终止正在运行的后台任务（POSIX 发 SIGTERM，Windows 用 taskkill /T 杀进程树）',
  operation: 'execute',
  shape: {
    jobId: z.string().describe('后台任务 ID')
  },
  outputShape: {
    id: z.string(),
    command: z.string(),
    status: z.enum(['running', 'done', 'failed']),
    exitCode: z.number().int().nullable().optional(),
    killed: z.boolean(),
    message: z.string()
  }
} as const

export const shellToolsSchema = [
  shWhichSchema,
  shRunSchema,
  shJobListSchema,
  shJobOutputSchema,
  shJobWaitSchema,
  shJobKillSchema
] as const

export const shellToolMap = {
  sh_which: { schema: shWhichSchema, handler: shWhich },
  sh_run: { schema: shRunSchema, handler: shRun },
  sh_job_list: { schema: shJobListSchema, handler: shJobList },
  sh_job_output: { schema: shJobOutputSchema, handler: shJobOutput },
  sh_job_wait: { schema: shJobWaitSchema, handler: shJobWait },
  sh_job_kill: { schema: shJobKillSchema, handler: shJobKill }
} as const

export const toolsSchema = shellToolsSchema
export const toolMap = shellToolMap
