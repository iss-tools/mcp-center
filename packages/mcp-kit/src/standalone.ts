import type { GuardContext, GuardResult } from '@iss-ai/mcp-center-plugin-sdk'
import type { ShellJob } from '@iss-ai/mcp-center-shared'
import type { McpDeps, McpLogInput, McpPackage, McpProvider } from './types.js'
import { createMcpProvider } from './compose.js'

export interface StandaloneOptions {
  /** 注册项 id，默认取包的 id。 */
  serverId?: string
  workspace?: string
  shellTimeoutMs?: number
  maxOutputChars?: number
  /** 判定钩子：不传则一律放行（独立运行时没有中心，也就没有审批队列）。 */
  authorize?: (context: GuardContext) => Promise<void> | void
  evaluate?: (context: GuardContext) => Promise<GuardResult> | GuardResult
  log?: (entry: McpLogInput) => void
}

/**
 * 让一个工具集包脱离中心单独运行的依赖实现。
 *
 * 中心里的 `McpDeps` 由 runtime 注入——工作区来自配置、authorize 会弹审批、
 * jobs 是中心的后台任务表。这套东西在「只跑一个工具集」的场景里不存在，
 * 所以这里给一份朴素的替代：工作区取当前目录、判定放行、日志写 stderr。
 *
 * 有了它，同一份工具集既能当内置源，也能被 stdio 独立入口直接挂给别的客户端。
 */
export function standaloneDeps(pkg: McpPackage, options: StandaloneOptions = {}): McpDeps {
  const workspace = options.workspace ?? process.cwd()
  const jobs = new Map<string, ShellJob>()
  const startedAt = new Date().toISOString()

  const report =
    options.log ??
    ((entry: McpLogInput) => {
      const suffix = entry.durationMs === undefined ? '' : ` (${entry.durationMs}ms)`
      process.stderr.write(`[${pkg.id}] ${entry.level} ${entry.tool}: ${entry.message}${suffix}\n`)
    })

  return {
    serverId: options.serverId ?? pkg.id,
    workspace: () => workspace,
    shellTimeoutMs: () => options.shellTimeoutMs ?? 120_000,
    maxOutputChars: () => options.maxOutputChars ?? 30_000,
    jobs,
    authorize: async (context) => {
      await options.authorize?.(context)
    },
    evaluate: async (context) =>
      (await options.evaluate?.(context)) ?? {
        decision: 'allow',
        reason: '独立运行：没有加载策略插件，操作直接放行'
      },
    pluginConfig: () => undefined,
    describe: () => ({
      mode: 'standalone',
      package: pkg.id,
      name: pkg.name,
      workspace,
      startedAt
    }),
    log: report
  }
}

/** 独立运行时的 provider：一个包一个 provider，工具名不带源前缀。 */
export function createStandaloneProvider(pkg: McpPackage, options: StandaloneOptions = {}): McpProvider {
  return createMcpProvider([pkg], standaloneDeps(pkg, options))
}
