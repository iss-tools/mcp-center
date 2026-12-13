import { execGit, resolvePath } from './helpers.js'
import type { GitContext } from './types.js'

const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_MAX_OUTPUT_CHARS = 30_000

export async function gitStatus(args: { repo?: string }, ctx: GitContext): Promise<string> {
  const cwd = resolvePath(args.repo, ctx.workspace)
  const out = await execGit(
    ['status', '--short', '--branch'],
    cwd,
    ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS
  )
  return out || '(工作区干净)'
}

export async function gitDiff(
  args: { repo?: string; staged?: boolean; file?: string },
  ctx: GitContext
): Promise<string> {
  const cwd = resolvePath(args.repo, ctx.workspace)
  const gitArgs = ['diff']
  if (args.staged) gitArgs.push('--staged')
  if (args.file) gitArgs.push('--', args.file)
  const out = await execGit(
    gitArgs,
    cwd,
    ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS
  )
  return out || '(没有差异)'
}

export async function gitLog(
  args: { repo?: string; limit?: number; oneline?: boolean },
  ctx: GitContext
): Promise<string> {
  const cwd = resolvePath(args.repo, ctx.workspace)
  const gitArgs = ['log', `--max-count=${Number(args.limit ?? 20)}`]
  if (args.oneline !== false) gitArgs.push('--oneline', '--decorate')
  return execGit(gitArgs, cwd, ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS, ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS)
}

export async function gitBranch(args: { repo?: string }, ctx: GitContext): Promise<string> {
  const cwd = resolvePath(args.repo, ctx.workspace)
  return execGit(
    ['branch', '--all', '--verbose'],
    cwd,
    ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS
  )
}

export async function gitCommit(
  args: { repo?: string; message: string; all?: boolean },
  ctx: GitContext
): Promise<string> {
  const cwd = resolvePath(args.repo, ctx.workspace)
  const gitArgs = ['commit', '-m', String(args.message ?? '')]
  if (args.all) gitArgs.splice(1, 0, '-a')
  return execGit(gitArgs, cwd, ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS, ctx.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS)
}
