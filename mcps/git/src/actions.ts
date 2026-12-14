import { execGit, resolvePath } from './helpers.js'
import type { GitContext } from './types.js'

const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_MAX_OUTPUT_CHARS = 30_000

function runGit(gitArgs: string[], repo: string | undefined, ctx: GitContext): Promise<string> {
  const cwd = resolvePath(repo, ctx.workspace)
  return execGit(gitArgs, cwd, ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS, ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS)
}

function assertSafeRef(value: string, label: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label} 不能为空`)
  if (trimmed.startsWith('-')) throw new Error(`${label} 不能以 "-" 开头：${trimmed}`)
  return trimmed
}

export async function gitStatus(args: { repo?: string }, ctx: GitContext): Promise<string> {
  const out = await runGit(['status', '--short', '--branch'], args.repo, ctx)
  return out || '(工作区干净)'
}

export async function gitDiff(
  args: { repo?: string; staged?: boolean; file?: string },
  ctx: GitContext
): Promise<string> {
  const gitArgs = ['diff']
  if (args.staged) gitArgs.push('--staged')
  if (args.file) gitArgs.push('--', args.file)
  const out = await runGit(gitArgs, args.repo, ctx)
  return out || '(没有差异)'
}

export async function gitLog(
  args: { repo?: string; limit?: number; oneline?: boolean },
  ctx: GitContext
): Promise<string> {
  const gitArgs = ['log', `--max-count=${Number(args.limit ?? 20)}`]
  if (args.oneline !== false) gitArgs.push('--oneline', '--decorate')
  return runGit(gitArgs, args.repo, ctx)
}

export async function gitShow(
  args: { repo?: string; ref?: string; statOnly?: boolean; file?: string },
  ctx: GitContext
): Promise<string> {
  const ref = assertSafeRef(args.ref ?? 'HEAD', 'ref')
  const gitArgs = ['show']
  if (args.statOnly) gitArgs.push('--stat')
  gitArgs.push(ref)
  if (args.file) gitArgs.push('--', args.file)
  return runGit(gitArgs, args.repo, ctx)
}

export async function gitBlame(
  args: { repo?: string; file: string; startLine?: number; endLine?: number },
  ctx: GitContext
): Promise<string> {
  const file = String(args.file ?? '').trim()
  if (!file) throw new Error('file 不能为空')
  const gitArgs = ['blame']
  if (args.startLine !== undefined) {
    const start = Math.max(1, Math.floor(args.startLine))
    const end = args.endLine !== undefined ? Math.max(start, Math.floor(args.endLine)) : start
    gitArgs.push('-L', `${start},${end}`)
  }
  gitArgs.push('--', file)
  return runGit(gitArgs, args.repo, ctx)
}

export async function gitRemote(args: { repo?: string }, ctx: GitContext): Promise<string> {
  const out = await runGit(['remote', '-v'], args.repo, ctx)
  return out || '(没有配置远程仓库)'
}

export async function gitBranch(args: { repo?: string }, ctx: GitContext): Promise<string> {
  return runGit(['branch', '--all', '--verbose'], args.repo, ctx)
}

export async function gitBranchDelete(
  args: { repo?: string; branch: string; force?: boolean },
  ctx: GitContext
): Promise<string> {
  const branch = assertSafeRef(args.branch, 'branch')
  return runGit(['branch', args.force ? '-D' : '-d', branch], args.repo, ctx)
}

export async function gitAdd(
  args: { repo?: string; paths?: string[]; all?: boolean },
  ctx: GitContext
): Promise<string> {
  const gitArgs = ['add']
  if (args.all) {
    gitArgs.push('-A')
  } else {
    const paths = (args.paths ?? []).map((p) => p.trim()).filter(Boolean)
    if (paths.length === 0) throw new Error('请提供 paths 或设置 all=true')
    gitArgs.push('--', ...paths)
  }
  const out = await runGit(gitArgs, args.repo, ctx)
  return out || '已暂存指定改动'
}

export async function gitRestore(
  args: { repo?: string; paths: string[]; staged?: boolean; source?: string },
  ctx: GitContext
): Promise<string> {
  const paths = (args.paths ?? []).map((p) => p.trim()).filter(Boolean)
  if (paths.length === 0) throw new Error('paths 不能为空')
  const gitArgs = ['restore']
  if (args.staged) gitArgs.push('--staged')
  if (args.source) gitArgs.push(`--source=${assertSafeRef(args.source, 'source')}`)
  gitArgs.push('--', ...paths)
  const out = await runGit(gitArgs, args.repo, ctx)
  return out || `已恢复 ${paths.length} 个路径`
}

export async function gitReset(
  args: { repo?: string; mode?: 'soft' | 'mixed' | 'hard'; ref?: string },
  ctx: GitContext
): Promise<string> {
  const mode = args.mode ?? 'mixed'
  const ref = assertSafeRef(args.ref ?? 'HEAD', 'ref')
  const out = await runGit(['reset', `--${mode}`, ref], args.repo, ctx)
  return out || `已执行 git reset --${mode} ${ref}`
}

export async function gitCheckout(
  args: { repo?: string; branch: string; create?: boolean; startPoint?: string },
  ctx: GitContext
): Promise<string> {
  const branch = assertSafeRef(args.branch, 'branch')
  const gitArgs = ['checkout']
  if (args.create) gitArgs.push('-b')
  gitArgs.push(branch)
  if (args.startPoint) gitArgs.push(assertSafeRef(args.startPoint, 'startPoint'))
  const out = await runGit(gitArgs, args.repo, ctx)
  return out || `已切换到分支 ${branch}`
}

export async function gitMerge(
  args: { repo?: string; branch?: string; noFf?: boolean; squash?: boolean; abort?: boolean },
  ctx: GitContext
): Promise<string> {
  if (args.abort) {
    const out = await runGit(['merge', '--abort'], args.repo, ctx)
    return out || '已中止当前合并'
  }
  const branch = assertSafeRef(args.branch ?? '', 'branch')
  const gitArgs = ['merge']
  if (args.noFf) gitArgs.push('--no-ff')
  if (args.squash) gitArgs.push('--squash')
  gitArgs.push(branch)
  return runGit(gitArgs, args.repo, ctx)
}

export async function gitStash(
  args: {
    repo?: string
    action: 'list' | 'push' | 'pop' | 'apply' | 'drop'
    message?: string
    ref?: string
    includeUntracked?: boolean
  },
  ctx: GitContext
): Promise<string> {
  const gitArgs = ['stash', args.action]
  if (args.action === 'push') {
    if (args.includeUntracked) gitArgs.push('-u')
    if (args.message?.trim()) gitArgs.push('-m', args.message.trim())
  } else if (args.action !== 'list' && args.ref?.trim()) {
    gitArgs.push(assertSafeRef(args.ref, 'ref'))
  }
  const out = await runGit(gitArgs, args.repo, ctx)
  if (!out && args.action === 'list') return '(没有 stash 记录)'
  return out || `git stash ${args.action} 完成`
}

export async function gitCommit(
  args: { repo?: string; message: string; all?: boolean },
  ctx: GitContext
): Promise<string> {
  const gitArgs = ['commit', '-m', String(args.message ?? '')]
  if (args.all) gitArgs.splice(1, 0, '-a')
  return runGit(gitArgs, args.repo, ctx)
}

export async function gitFetch(
  args: { repo?: string; remote?: string; branch?: string; prune?: boolean; all?: boolean },
  ctx: GitContext
): Promise<string> {
  const gitArgs = ['fetch']
  if (args.all) gitArgs.push('--all')
  if (args.prune) gitArgs.push('--prune')
  if (!args.all && args.remote?.trim()) gitArgs.push(assertSafeRef(args.remote, 'remote'))
  if (!args.all && args.branch?.trim()) gitArgs.push(assertSafeRef(args.branch, 'branch'))
  const out = await runGit(gitArgs, args.repo, ctx)
  return out || 'git fetch 完成'
}

export async function gitPull(
  args: { repo?: string; remote?: string; branch?: string; rebase?: boolean },
  ctx: GitContext
): Promise<string> {
  const gitArgs = ['pull']
  if (args.rebase) gitArgs.push('--rebase')
  if (args.remote?.trim()) gitArgs.push(assertSafeRef(args.remote, 'remote'))
  if (args.branch?.trim()) gitArgs.push(assertSafeRef(args.branch, 'branch'))
  return runGit(gitArgs, args.repo, ctx)
}

export async function gitPush(
  args: { repo?: string; remote?: string; branch?: string; setUpstream?: boolean; force?: boolean; tags?: boolean },
  ctx: GitContext
): Promise<string> {
  const gitArgs = ['push']
  if (args.setUpstream) gitArgs.push('-u')
  if (args.force) gitArgs.push('--force')
  if (args.tags) gitArgs.push('--tags')
  if (args.remote?.trim()) gitArgs.push(assertSafeRef(args.remote, 'remote'))
  if (args.branch?.trim()) gitArgs.push(assertSafeRef(args.branch, 'branch'))
  return runGit(gitArgs, args.repo, ctx)
}
