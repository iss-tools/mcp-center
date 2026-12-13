import fs from 'node:fs/promises'
import path from 'node:path'
import { moveToTrashAsync, type McpPackage } from '@iss-ai/mcp-center-core'
import { adaptToolMap, authorizePath, fail, realPathFor, resolvePath, shellQuote } from '@iss-ai/mcp-center-mcp-kit'
import { fsToolMap, type FsContext } from '@iss-ai/mcp-center-mcp-files'
import { gitToolMap, type GitContext } from '@iss-ai/mcp-center-mcp-git'
import { shellToolMap, type ShellContext } from '@iss-ai/mcp-center-mcp-shell'

const FS_ACTION_LABELS: Record<string, string> = {
  fs_list: '操作',
  fs_read: '读取',
  fs_write: '写入',
  fs_edit: '编辑',
  fs_delete: '删除'
}

export const filesMcp: McpPackage = adaptToolMap<FsContext>(fsToolMap, {
  id: 'files',
  name: '文件工具集',
  description: '读、写、编辑、删除与列目录，写操作受策略插件约束',
  guardFields: ['operation', 'path'],
  createContext: (deps) => ({
    workspace: deps.workspace(),
    moveToTrash: moveToTrashAsync
  }),
  async beforeExecute(toolName, schema, args, deps) {
    const workspace = deps.workspace()
    const rawPath = String(args.path ?? '.')

    if (toolName === 'fs_delete') {
      const unresolved = resolvePath(rawPath, workspace)
      let lstat: Awaited<ReturnType<typeof fs.lstat>>
      try {
        lstat = await fs.lstat(unresolved)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          const target = realPathFor(rawPath, workspace)
          await deps.authorize({
            operation: 'delete',
            cwd: workspace,
            targetPath: target,
            tool: 'fs_delete',
            serverId: deps.serverId
          })
          return { reject: fail(`路径不存在：${target}`) }
        }
        throw error
      }

      // 符号链接只校验父目录授权，后续直接 unlink 链接本身，避免顺着链接删掉外部目标。
      if (lstat.isSymbolicLink()) {
        const parentAuth = await authorizePath(deps, {
          rawPath: path.dirname(unresolved),
          operation: 'delete',
          tool: 'fs_delete',
          actionLabel: '删除'
        })
        if (!parentAuth.ok) return { reject: parentAuth.result }
        const linkPath = path.join(parentAuth.target, path.basename(unresolved))
        return { args: { ...args, path: linkPath, expectSymlink: true } }
      }

      const auth = await authorizePath(deps, {
        rawPath,
        operation: 'delete',
        tool: 'fs_delete',
        actionLabel: '删除'
      })
      if (!auth.ok) return { reject: auth.result }
      return { args: { ...args, path: auth.target, expectSymlink: false } }
    }

    const auth = await authorizePath(deps, {
      rawPath,
      operation: schema.operation as 'read' | 'write' | 'delete',
      tool: toolName,
      actionLabel: FS_ACTION_LABELS[toolName] ?? '操作'
    })
    if (!auth.ok) return { reject: auth.result }
    return { args: { ...args, path: auth.target } }
  }
})

function buildGitAuthCommand(toolName: string, args: Record<string, unknown>): string {
  switch (toolName) {
    case 'git_status':
      return 'git status --short --branch'
    case 'git_diff': {
      const parts = ['git', 'diff']
      if (args.staged) parts.push('--staged')
      if (typeof args.file === 'string' && args.file) parts.push('--', shellQuote(args.file))
      return parts.join(' ')
    }
    case 'git_log': {
      const parts = ['git', 'log', `--max-count=${Number(args.limit ?? 20)}`]
      if (args.oneline !== false) parts.push('--oneline', '--decorate')
      return parts.join(' ')
    }
    case 'git_branch':
      return 'git branch --all --verbose'
    case 'git_commit':
      // 不把自由文本提交信息拼进 command，避免提交说明中出现 sudo / 管道符等词被误拒。
      return args.all ? 'git commit -a' : 'git commit'
    default:
      return `git ${toolName}`
  }
}

export const gitMcp: McpPackage = adaptToolMap<GitContext>(gitToolMap, {
  id: 'git',
  name: 'Git 工具集',
  description: '状态、差异、日志、分支与提交，命令同样经过策略判定',
  guardFields: ['operation', 'command', 'path'],
  createContext: (deps) => ({
    workspace: deps.workspace(),
    timeoutMs: deps.shellTimeoutMs(),
    maxOutputChars: deps.maxOutputChars()
  }),
  async beforeExecute(toolName, schema, args, deps) {
    const repo = realPathFor(String(args.repo ?? '.'), deps.workspace())
    await deps.authorize({
      operation: schema.operation,
      cwd: repo,
      command: buildGitAuthCommand(toolName, args),
      targetPath: repo,
      tool: toolName,
      serverId: deps.serverId
    })
    return { args: { ...args, repo } }
  }
})

export const shellMcp: McpPackage = adaptToolMap<ShellContext>(shellToolMap, {
  id: 'shell',
  name: '命令工具集',
  description: '前台执行与后台任务，超时与输出裁剪由中心统一控制',
  guardFields: ['operation', 'command', 'path'],
  createContext: (deps) => ({
    workspace: deps.workspace(),
    timeoutMs: deps.shellTimeoutMs(),
    maxOutputChars: deps.maxOutputChars(),
    jobs: deps.jobs,
    recordCommand: deps.recordCommand
  }),
  async beforeExecute(toolName, _schema, args, deps) {
    if (toolName === 'sh_run') {
      const cwd = realPathFor(String(args.cwd ?? '.'), deps.workspace())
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
      return { args: { ...args, cwd, command } }
    }

    if (toolName === 'sh_job_output' && args.kill) {
      const job = deps.jobs.get(String(args.jobId ?? ''))
      if (job && job.status === 'running' && job.pid) {
        await deps.authorize({
          operation: 'execute',
          cwd: job.cwd,
          command: `kill ${job.id}`,
          targetPath: job.cwd,
          tool: 'sh_job_output',
          serverId: deps.serverId
        })
      }
    }
  }
})

export const builtinMcps: McpPackage[] = [filesMcp, shellMcp, gitMcp]
