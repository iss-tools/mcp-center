import { z } from 'zod'
import { shJobList, shJobOutput, shRun } from './actions.js'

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
  description: '查看后台任务输出，可选终止任务',
  operation: 'read',
  shape: {
    jobId: z.string().describe('后台任务 ID'),
    kill: z.boolean().optional().describe('是否终止任务（POSIX 发 SIGTERM，Windows 用 taskkill /T 杀进程树）')
  }
} as const

export const shellToolsSchema = [shRunSchema, shJobListSchema, shJobOutputSchema] as const

export const shellToolMap = {
  sh_run: { schema: shRunSchema, handler: shRun },
  sh_job_list: { schema: shJobListSchema, handler: shJobList },
  sh_job_output: { schema: shJobOutputSchema, handler: shJobOutput }
} as const

export const toolsSchema = shellToolsSchema
export const toolMap = shellToolMap
