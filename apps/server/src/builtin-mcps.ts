import fs from 'node:fs/promises'
import path from 'node:path'
import { moveToTrashAsync, type McpPackage } from '@iss-ai/mcp-center-core'
import { adaptToolMap, authorizePath, fail, realPathFor, resolvePath, shellQuote } from '@iss-ai/mcp-center-mcp-kit'
import { fsToolMap, type FsContext } from '@iss-ai/mcp-center-mcp-files'
import { gitToolMap, type GitContext } from '@iss-ai/mcp-center-mcp-git'
import { shellToolMap, type ShellContext } from '@iss-ai/mcp-center-mcp-shell'
import { webToolMap, type WebContext } from '@iss-ai/mcp-center-mcp-search'
import { appleToolMap, type AppleContext } from '@iss-ai/mcp-center-mcp-apple'
import { macosToolMap, type MacOsContext } from '@iss-ai/mcp-center-mcp-macos'

const FS_ACTION_LABELS: Record<string, string> = {
  fs_list: '操作',
  fs_tree: '浏览',
  fs_stat: '查看',
  fs_find: '查找',
  fs_search: '搜索',
  fs_read: '读取',
  fs_write: '写入',
  fs_append: '追加',
  fs_edit: '编辑',
  fs_mkdir: '创建目录',
  fs_move: '移动',
  fs_copy: '复制',
  fs_delete: '删除'
}

export const filesMcp: McpPackage = adaptToolMap<FsContext>(fsToolMap, {
  id: 'files',
  name: '文件工具集',
  description: '目录浏览、查找、文本搜索、读写编辑、移动复制与删除，写操作受策略插件约束',
  guardFields: ['operation', 'path'],
  createContext: (deps) => ({
    workspace: deps.workspace(),
    moveToTrash: moveToTrashAsync
  }),
  async beforeExecute(toolName, schema, args, deps) {
    const workspace = deps.workspace()

    if (toolName === 'fs_move' || toolName === 'fs_copy') {
      const fromOp = toolName === 'fs_move' ? 'delete' : 'read'
      const fromAuth = await authorizePath(deps, {
        rawPath: String(args.from ?? ''),
        operation: fromOp,
        tool: toolName,
        actionLabel: toolName === 'fs_move' ? '移动源路径' : '复制源路径'
      })
      if (!fromAuth.ok) return { reject: fromAuth.result }

      const toAuth = await authorizePath(deps, {
        rawPath: String(args.to ?? ''),
        operation: 'write',
        tool: toolName,
        actionLabel: toolName === 'fs_move' ? '移动目标路径' : '复制目标路径'
      })
      if (!toAuth.ok) return { reject: toAuth.result }
      return { args: { ...args, from: fromAuth.target, to: toAuth.target } }
    }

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

function quotePaths(paths: unknown): string[] {
  if (!Array.isArray(paths)) return []
  return paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0).map((p) => shellQuote(p.trim()))
}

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
    case 'git_show': {
      const parts = ['git', 'show']
      if (args.statOnly) parts.push('--stat')
      parts.push(shellQuote(typeof args.ref === 'string' && args.ref.trim() ? args.ref.trim() : 'HEAD'))
      if (typeof args.file === 'string' && args.file) parts.push('--', shellQuote(args.file))
      return parts.join(' ')
    }
    case 'git_blame': {
      const parts = ['git', 'blame']
      if (typeof args.startLine === 'number') {
        const start = Math.max(1, Math.floor(args.startLine))
        const end = typeof args.endLine === 'number' ? Math.max(start, Math.floor(args.endLine)) : start
        parts.push('-L', `${start},${end}`)
      }
      if (typeof args.file === 'string' && args.file.trim()) parts.push('--', shellQuote(args.file.trim()))
      return parts.join(' ')
    }
    case 'git_remote':
      return 'git remote -v'
    case 'git_branch':
      return 'git branch --all --verbose'
    case 'git_branch_delete': {
      const parts = ['git', 'branch', args.force ? '-D' : '-d']
      if (typeof args.branch === 'string' && args.branch.trim()) parts.push(shellQuote(args.branch.trim()))
      return parts.join(' ')
    }
    case 'git_add': {
      if (args.all) return 'git add -A'
      const quoted = quotePaths(args.paths)
      return quoted.length > 0 ? `git add -- ${quoted.join(' ')}` : 'git add'
    }
    case 'git_restore': {
      const parts = ['git', 'restore']
      if (args.staged) parts.push('--staged')
      if (typeof args.source === 'string' && args.source.trim()) {
        parts.push(`--source=${shellQuote(args.source.trim())}`)
      }
      const quoted = quotePaths(args.paths)
      if (quoted.length > 0) parts.push('--', ...quoted)
      return parts.join(' ')
    }
    case 'git_reset': {
      const mode = typeof args.mode === 'string' ? args.mode : 'mixed'
      const ref = typeof args.ref === 'string' && args.ref.trim() ? args.ref.trim() : 'HEAD'
      return `git reset --${mode} ${shellQuote(ref)}`
    }
    case 'git_checkout': {
      const parts = ['git', 'checkout']
      if (args.create) parts.push('-b')
      if (typeof args.branch === 'string' && args.branch.trim()) parts.push(shellQuote(args.branch.trim()))
      if (typeof args.startPoint === 'string' && args.startPoint.trim()) parts.push(shellQuote(args.startPoint.trim()))
      return parts.join(' ')
    }
    case 'git_merge': {
      if (args.abort) return 'git merge --abort'
      const parts = ['git', 'merge']
      if (args.noFf) parts.push('--no-ff')
      if (args.squash) parts.push('--squash')
      if (typeof args.branch === 'string' && args.branch.trim()) parts.push(shellQuote(args.branch.trim()))
      return parts.join(' ')
    }
    case 'git_stash': {
      const action = typeof args.action === 'string' ? args.action : 'list'
      const parts = ['git', 'stash', action]
      if (action === 'push' && args.includeUntracked) parts.push('-u')
      if (action !== 'list' && action !== 'push' && typeof args.ref === 'string' && args.ref.trim()) {
        parts.push(shellQuote(args.ref.trim()))
      }
      return parts.join(' ')
    }
    case 'git_commit':
      // 不把自由文本提交信息拼进 command，避免提交说明中出现 sudo / 管道符等词被误拒。
      return args.all ? 'git commit -a' : 'git commit'
    case 'git_fetch': {
      const parts = ['git', 'fetch']
      if (args.all) parts.push('--all')
      if (args.prune) parts.push('--prune')
      if (!args.all && typeof args.remote === 'string' && args.remote.trim()) parts.push(shellQuote(args.remote.trim()))
      if (!args.all && typeof args.branch === 'string' && args.branch.trim()) parts.push(shellQuote(args.branch.trim()))
      return parts.join(' ')
    }
    case 'git_pull': {
      const parts = ['git', 'pull']
      if (args.rebase) parts.push('--rebase')
      if (typeof args.remote === 'string' && args.remote.trim()) parts.push(shellQuote(args.remote.trim()))
      if (typeof args.branch === 'string' && args.branch.trim()) parts.push(shellQuote(args.branch.trim()))
      return parts.join(' ')
    }
    case 'git_push': {
      const parts = ['git', 'push']
      if (args.setUpstream) parts.push('-u')
      if (args.force) parts.push('--force')
      if (args.tags) parts.push('--tags')
      if (typeof args.remote === 'string' && args.remote.trim()) parts.push(shellQuote(args.remote.trim()))
      if (typeof args.branch === 'string' && args.branch.trim()) parts.push(shellQuote(args.branch.trim()))
      return parts.join(' ')
    }
    default:
      return `git ${toolName}`
  }
}

export const gitMcp: McpPackage = adaptToolMap<GitContext>(gitToolMap, {
  id: 'git',
  name: 'Git 工具集',
  description: '状态、差异、提交详情、暂存恢复、分支储藏与推送拉取，命令同样经过策略判定',
  guardFields: ['operation', 'command', 'path'],
  createContext: (deps) => ({
    workspace: deps.workspace(),
    timeoutMs: deps.shellTimeoutMs(),
    maxOutputChars: deps.maxOutputChars()
  }),
  async beforeExecute(toolName, schema, args, deps) {
    const repo = realPathFor(String(args.repo ?? '.'), deps.workspace())
    const operation = toolName === 'git_stash' && args.action === 'list' ? 'read' : schema.operation
    await deps.authorize({
      operation,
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
  description: '前台执行与后台任务管理，超时与输出裁剪由中心统一控制',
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

    if (toolName === 'sh_job_kill') {
      const job = deps.jobs.get(String(args.jobId ?? ''))
      if (job && job.status === 'running' && job.pid) {
        await deps.authorize({
          operation: 'execute',
          cwd: job.cwd,
          command: `kill ${job.id}`,
          targetPath: job.cwd,
          tool: 'sh_job_kill',
          serverId: deps.serverId
        })
      }
    }
  }
})

export const searchMcp: McpPackage = adaptToolMap<WebContext>(webToolMap, {
  id: 'search',
  name: '网页搜索工具集',
  description: '多引擎联网搜索与网页正文提取，支持免 Key 开箱即用与自动降级',
  createContext: (deps) => ({
    env: deps.env?.(),
    timeoutMs: deps.shellTimeoutMs(),
    maxOutputChars: deps.maxOutputChars()
  })
})

export const appleMcp: McpPackage = adaptToolMap<AppleContext>(appleToolMap, {
  id: 'apple',
  name: 'Apple 应用工具集',
  description:
    'macOS 本地应用工具集（Numbers / Pages / Keynote / 备忘录 / 邮件 / 日历 / 提醒事项 / 通讯录，纯 TS + osascript）',
  createContext: (deps) => ({
    workspace: deps.workspace(),
    timeoutMs: deps.shellTimeoutMs(),
    maxOutputChars: deps.maxOutputChars()
  })
})

export const macosMcp: McpPackage = adaptToolMap<MacOsContext>(macosToolMap, {
  id: 'macos',
  name: 'macOS 系统工具集',
  description:
    'Vision OCR/二维码、PDFKit、剪贴板、通知、快捷指令、Finder 选区、浏览器标签页、sips/textutil 转换与系统控制',
  createContext: (deps) => ({
    workspace: deps.workspace(),
    timeoutMs: deps.shellTimeoutMs(),
    maxOutputChars: deps.maxOutputChars()
  })
})

export const builtinMcps: McpPackage[] = [
  filesMcp,
  shellMcp,
  gitMcp,
  searchMcp,
  ...(process.platform === 'darwin' ? [appleMcp, macosMcp] : [])
]
