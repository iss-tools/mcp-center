import { z } from 'zod'
import type { McpDeps, ToolRegistrar } from '@iss-ai/mcp-center-mcp-kit'
import { fail, ok, realPathFor, runCommand } from '@iss-ai/mcp-center-mcp-kit'

function shellQuote(value: string): string {
  return /[\s"'$`\\]/.test(value) ? `'${value.replace(/'/g, `'\\''`)}'` : value
}

/** Git 工具：读操作同样走策略判定，写操作（commit）额外受命令规则约束。 */
export function registerGitTools({ register }: ToolRegistrar, deps: McpDeps): void {
  const workspace = () => deps.workspace()

  const git = (
    name: string,
    description: string,
    shape: z.ZodRawShape,
    operation: 'read' | 'execute',
    buildArgs: (args: Record<string, unknown>) => string[],
    render: (result: { stdout: string; stderr: string; code: number | null }) => string,
    buildAuthCommand?: (args: Record<string, unknown>, gitArgs: string[]) => string
  ) => {
    register(name, description, shape, operation, async (args) => {
      const repo = realPathFor((args.repo as string) ?? '.', workspace())
      const gitArgs = buildArgs(args)
      const authCommand = buildAuthCommand
        ? buildAuthCommand(args, gitArgs)
        : `git ${gitArgs.map(shellQuote).join(' ')}`
      await deps.authorize({
        operation,
        cwd: repo,
        command: authCommand,
        targetPath: repo,
        tool: name,
        serverId: deps.serverId
      })
      const result = await runCommand('git', gitArgs, repo, deps.shellTimeoutMs(), deps.maxOutputChars())
      if (result.timedOut) return fail(`git ${gitArgs[0]} 执行超时（${deps.shellTimeoutMs()}ms）`)
      if (result.code !== 0) return fail(result.stderr || result.stdout || `git 退出码 ${result.code}`)
      return ok(render(result))
    })
  }

  git(
    'git_status',
    '查看 Git 工作区状态',
    { repo: z.string().optional().describe('仓库路径，默认工作区') },
    'read',
    () => ['status', '--short', '--branch'],
    (result) => result.stdout || '(工作区干净)'
  )

  git(
    'git_diff',
    '查看 Git 差异',
    {
      repo: z.string().optional(),
      staged: z.boolean().optional().describe('是否查看已暂存差异'),
      file: z.string().optional().describe('限定文件路径')
    },
    'read',
    (args) => {
      const values = ['diff']
      if (args.staged) values.push('--staged')
      if (typeof args.file === 'string' && args.file) values.push('--', args.file)
      return values
    },
    (result) => result.stdout || '(没有差异)'
  )

  git(
    'git_log',
    '查看提交历史',
    {
      repo: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      oneline: z.boolean().optional()
    },
    'read',
    (args) => {
      const values = ['log', `--max-count=${Number(args.limit ?? 20)}`]
      if (args.oneline !== false) values.push('--oneline', '--decorate')
      return values
    },
    (result) => result.stdout
  )

  git(
    'git_branch',
    '查看本地与远程分支',
    { repo: z.string().optional() },
    'read',
    () => ['branch', '--all', '--verbose'],
    (result) => result.stdout
  )

  git(
    'git_commit',
    '提交已暂存的改动（提交信息由调用方提供）',
    {
      repo: z.string().optional(),
      message: z.string().describe('提交信息'),
      all: z.boolean().optional().describe('是否先暂存所有已跟踪文件的改动')
    },
    'execute',
    (args) => {
      const values = ['commit', '-m', String(args.message ?? '')]
      if (args.all) values.splice(1, 0, '-a')
      return values
    },
    (result) => result.stdout,
    // 不把自由文本提交信息拼进 command，避免提交说明中出现 sudo / 管道符等词被误拒。
    (args) => (args.all ? 'git commit -a' : 'git commit')
  )
}
