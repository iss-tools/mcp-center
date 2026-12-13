import { z } from 'zod'
import { gitBranch, gitCommit, gitDiff, gitLog, gitStatus } from './actions.js'

export const gitStatusSchema = {
  name: 'git_status',
  description: '查看 Git 工作区状态',
  operation: 'read',
  shape: { repo: z.string().optional().describe('仓库路径，默认工作区') }
} as const

export const gitDiffSchema = {
  name: 'git_diff',
  description: '查看 Git 差异',
  operation: 'read',
  shape: {
    repo: z.string().optional(),
    staged: z.boolean().optional().describe('是否查看已暂存差异'),
    file: z.string().optional().describe('限定文件路径')
  }
} as const

export const gitLogSchema = {
  name: 'git_log',
  description: '查看提交历史',
  operation: 'read',
  shape: {
    repo: z.string().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    oneline: z.boolean().optional()
  }
} as const

export const gitBranchSchema = {
  name: 'git_branch',
  description: '查看本地与远程分支',
  operation: 'read',
  shape: { repo: z.string().optional() }
} as const

export const gitCommitSchema = {
  name: 'git_commit',
  description: '提交已暂存的改动（提交信息由调用方提供）',
  operation: 'execute',
  shape: {
    repo: z.string().optional(),
    message: z.string().describe('提交信息'),
    all: z.boolean().optional().describe('是否先暂存所有已跟踪文件的改动')
  }
} as const

export const gitToolsSchema = [gitStatusSchema, gitDiffSchema, gitLogSchema, gitBranchSchema, gitCommitSchema] as const

export const gitToolMap = {
  git_status: { schema: gitStatusSchema, handler: gitStatus },
  git_diff: { schema: gitDiffSchema, handler: gitDiff },
  git_log: { schema: gitLogSchema, handler: gitLog },
  git_branch: { schema: gitBranchSchema, handler: gitBranch },
  git_commit: { schema: gitCommitSchema, handler: gitCommit }
} as const

export const toolsSchema = gitToolsSchema
export const toolMap = gitToolMap
