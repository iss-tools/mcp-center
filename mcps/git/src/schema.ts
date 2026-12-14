import { z } from 'zod'
import {
  gitAdd,
  gitBlame,
  gitBranch,
  gitBranchDelete,
  gitCheckout,
  gitCommit,
  gitDiff,
  gitFetch,
  gitLog,
  gitMerge,
  gitPull,
  gitPush,
  gitRemote,
  gitReset,
  gitRestore,
  gitShow,
  gitStash,
  gitStatus
} from './actions.js'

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

export const gitShowSchema = {
  name: 'git_show',
  description: '查看指定提交的元信息与差异',
  operation: 'read',
  shape: {
    repo: z.string().optional(),
    ref: z.string().optional().describe('提交哈希、标签或分支名，默认 HEAD'),
    statOnly: z.boolean().optional().describe('是否仅显示改动统计（--stat）'),
    file: z.string().optional().describe('限定文件路径')
  }
} as const

export const gitBlameSchema = {
  name: 'git_blame',
  description: '按文件及行范围追溯每行代码的最后修改提交',
  operation: 'read',
  shape: {
    repo: z.string().optional(),
    file: z.string().min(1).describe('文件路径'),
    startLine: z.number().int().min(1).optional().describe('起始行号'),
    endLine: z.number().int().min(1).optional().describe('结束行号')
  }
} as const

export const gitRemoteSchema = {
  name: 'git_remote',
  description: '查看已配置的远程仓库名称与地址',
  operation: 'read',
  shape: { repo: z.string().optional() }
} as const

export const gitBranchSchema = {
  name: 'git_branch',
  description: '查看本地与远程分支',
  operation: 'read',
  shape: { repo: z.string().optional() }
} as const

export const gitBranchDeleteSchema = {
  name: 'git_branch_delete',
  description: '删除本地分支（默认 -d 安全删除，force=true 使用 -D 强制删除）',
  operation: 'execute',
  shape: {
    repo: z.string().optional(),
    branch: z.string().min(1).describe('要删除的本地分支名'),
    force: z.boolean().optional().describe('是否强制删除未合并分支（-D）')
  }
} as const

export const gitAddSchema = {
  name: 'git_add',
  description: '暂存指定文件或全部改动',
  operation: 'write',
  shape: {
    repo: z.string().optional(),
    paths: z.array(z.string().min(1)).optional().describe('要暂存的文件路径列表'),
    all: z.boolean().optional().describe('是否暂存全部改动（git add -A）')
  }
} as const

export const gitRestoreSchema = {
  name: 'git_restore',
  description: '取消暂存或还原工作区文件改动',
  operation: 'write',
  shape: {
    repo: z.string().optional(),
    paths: z.array(z.string().min(1)).min(1).describe('要恢复的文件路径列表'),
    staged: z.boolean().optional().describe('是否取消暂存（--staged）'),
    source: z.string().optional().describe('从指定提交或分支恢复（--source）')
  }
} as const

export const gitResetSchema = {
  name: 'git_reset',
  description: '移动 HEAD 回退提交（支持 soft / mixed / hard）',
  operation: 'execute',
  shape: {
    repo: z.string().optional(),
    mode: z.enum(['soft', 'mixed', 'hard']).optional().describe('重置模式，默认 mixed'),
    ref: z.string().optional().describe('目标提交或引用，默认 HEAD')
  }
} as const

export const gitCheckoutSchema = {
  name: 'git_checkout',
  description: '切换分支或基于当前/指定起点新建分支',
  operation: 'execute',
  shape: {
    repo: z.string().optional(),
    branch: z.string().min(1).describe('目标分支名'),
    create: z.boolean().optional().describe('是否新建分支（-b）'),
    startPoint: z.string().optional().describe('新建分支时的起点提交或分支')
  }
} as const

export const gitMergeSchema = {
  name: 'git_merge',
  description: '合并指定分支到当前分支，或中止冲突中的合并',
  operation: 'execute',
  shape: {
    repo: z.string().optional(),
    branch: z.string().optional().describe('要合并的分支名（abort=true 时可省略）'),
    noFf: z.boolean().optional().describe('是否禁用快进合并（--no-ff）'),
    squash: z.boolean().optional().describe('是否压缩合并改动到工作区（--squash）'),
    abort: z.boolean().optional().describe('是否中止当前冲突合并（--abort）')
  }
} as const

export const gitStashSchema = {
  name: 'git_stash',
  description: '管理工作区储藏（list / push / pop / apply / drop）',
  operation: 'execute',
  shape: {
    repo: z.string().optional(),
    action: z.enum(['list', 'push', 'pop', 'apply', 'drop']).describe('储藏操作类型'),
    message: z.string().optional().describe('push 时的说明信息'),
    ref: z.string().optional().describe('pop / apply / drop 时指定的 stash 引用，如 stash@{0}'),
    includeUntracked: z.boolean().optional().describe('push 时是否包含未跟踪文件（-u）')
  }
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

export const gitFetchSchema = {
  name: 'git_fetch',
  description: '从远程仓库同步最新引用但不修改工作区',
  operation: 'execute',
  shape: {
    repo: z.string().optional(),
    remote: z.string().optional().describe('远程仓库名'),
    branch: z.string().optional().describe('远程分支名'),
    prune: z.boolean().optional().describe('是否清理已删除的远程追踪分支（--prune）'),
    all: z.boolean().optional().describe('是否拉取所有远程仓库（--all）')
  }
} as const

export const gitPullSchema = {
  name: 'git_pull',
  description: '从远程仓库拉取更新',
  operation: 'execute',
  shape: {
    repo: z.string().optional(),
    remote: z.string().optional().describe('远程仓库名，默认跟踪上游'),
    branch: z.string().optional().describe('远程分支名'),
    rebase: z.boolean().optional().describe('是否使用 --rebase')
  }
} as const

export const gitPushSchema = {
  name: 'git_push',
  description: '推送本地提交到远程仓库',
  operation: 'execute',
  shape: {
    repo: z.string().optional(),
    remote: z.string().optional().describe('远程仓库名'),
    branch: z.string().optional().describe('分支名'),
    setUpstream: z.boolean().optional().describe('是否设置上游跟踪分支（-u）'),
    force: z.boolean().optional().describe('是否强制推送（--force）'),
    tags: z.boolean().optional().describe('是否推送标签（--tags）')
  }
} as const

export const gitToolsSchema = [
  gitStatusSchema,
  gitDiffSchema,
  gitLogSchema,
  gitShowSchema,
  gitBlameSchema,
  gitRemoteSchema,
  gitBranchSchema,
  gitBranchDeleteSchema,
  gitAddSchema,
  gitRestoreSchema,
  gitResetSchema,
  gitCheckoutSchema,
  gitMergeSchema,
  gitStashSchema,
  gitCommitSchema,
  gitFetchSchema,
  gitPullSchema,
  gitPushSchema
] as const

export const gitToolMap = {
  git_status: { schema: gitStatusSchema, handler: gitStatus },
  git_diff: { schema: gitDiffSchema, handler: gitDiff },
  git_log: { schema: gitLogSchema, handler: gitLog },
  git_show: { schema: gitShowSchema, handler: gitShow },
  git_blame: { schema: gitBlameSchema, handler: gitBlame },
  git_remote: { schema: gitRemoteSchema, handler: gitRemote },
  git_branch: { schema: gitBranchSchema, handler: gitBranch },
  git_branch_delete: { schema: gitBranchDeleteSchema, handler: gitBranchDelete },
  git_add: { schema: gitAddSchema, handler: gitAdd },
  git_restore: { schema: gitRestoreSchema, handler: gitRestore },
  git_reset: { schema: gitResetSchema, handler: gitReset },
  git_checkout: { schema: gitCheckoutSchema, handler: gitCheckout },
  git_merge: { schema: gitMergeSchema, handler: gitMerge },
  git_stash: { schema: gitStashSchema, handler: gitStash },
  git_commit: { schema: gitCommitSchema, handler: gitCommit },
  git_fetch: { schema: gitFetchSchema, handler: gitFetch },
  git_pull: { schema: gitPullSchema, handler: gitPull },
  git_push: { schema: gitPushSchema, handler: gitPush }
} as const

export const toolsSchema = gitToolsSchema
export const toolMap = gitToolMap
