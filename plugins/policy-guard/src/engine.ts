import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DECISION_WEIGHT,
  expandHome,
  isInside,
  matchesToolPattern,
  resolveRealPath,
  resolveUserPath,
  type CallContext,
  type CenterPlugin,
  type ExplainResult,
  type ExplainStep
} from '@iss-ai/mcp-center-plugin-sdk'
import {
  defaultPolicy,
  type PathRoot,
  type PathScope,
  type PolicyConfig,
  type PolicyContext,
  type PolicyDecision,
  type PolicyMatch,
  type PolicyResult,
  type PolicyRule,
  type RootsMode
} from './types.js'

export * from './types.js'

/** 版本号从插件自己的 package.json 读，避免发版后版本展示过期。 */
function readVersion(): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version?: string
    }
    return typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

const VERSION = readVersion()

/** 路径解析与符号链接处理由 plugin-sdk 统一提供，插件与执行器共用一份实现。 */
export { expandHome, resolveUserPath }

const DECISION_LABEL: Record<PolicyDecision, string> = { deny: '拒绝', ask: '询问', allow: '放行' }
const ROOTS_MODE_LABEL: Record<RootsMode, string> = {
  dynamic: '动态工作区',
  strict: '严格白名单',
  unrestricted: '不限制目录'
}

const MAX_REGEX_LENGTH = 512
const MAX_REGEX_CACHE = 500
const regexCache = new Map<string, RegExp | null>()

function safeRegex(pattern: string): RegExp | null {
  if (pattern.length > MAX_REGEX_LENGTH) return null
  const cached = regexCache.get(pattern)
  if (cached !== undefined) return cached
  let compiled: RegExp | null
  try {
    compiled = new RegExp(pattern, 'i')
  } catch {
    compiled = null
  }
  if (regexCache.size >= MAX_REGEX_CACHE) regexCache.clear()
  regexCache.set(pattern, compiled)
  return compiled
}

function normalizeCommand(command: string): string {
  return command.trim().replace(/\s+/g, ' ')
}

/**
 * Shell control syntax can turn an otherwise read-only command into a compound
 * command. We deliberately ask for approval instead of trying to parse shell
 * quoting with a regular expression.
 */
function containsShellControlSyntax(command: string): boolean {
  return command.includes('\0') || /[;|&<>()\x60\n\r^]|\$[({A-Za-z_0-9@*#?!-]|%[^%\s]+%/.test(command)
}

/**
 * 即使命中只读放行规则，也不能放过带执行或写盘语义的子命令/参数。
 */
function hasUnsafeAllowCommand(command: string): boolean {
  if (/^find\b/i.test(command)) {
    return /(?:^|\s)-(?:exec|execdir|ok|okdir|delete|fls|fprint0?|fprintf)\b/i.test(command)
  }
  if (/^fd\b/i.test(command)) {
    return /(?:^|\s)(?:-[xX](?:\s|$)|--exec(?:-batch)?(?:=|\s|$))/.test(command)
  }
  if (/^rg\b/i.test(command)) {
    return /(?:^|\s)--pre(?:=|\s|$)/i.test(command)
  }
  if (/^[gmn]?awk\b/i.test(command)) {
    return /\bsystem\s*\(|\bgetline\b/i.test(command)
  }
  if (/^sed\b/i.test(command)) {
    return (
      /(?:^|\s)(?:-[a-zA-Z]*i|--in-place(?:=|\s|$))/.test(command) ||
      /(?:[/#@!:,;])[0-9gipI]*[ew](?:[\s'"`;]|$)/.test(command) ||
      /(?:^|['"\s;])(?:\d+(?:,(?:\d+|\$))?|\$)?[ew](?:\s|['"]|$)/.test(command)
    )
  }
  if (/^python3?\b/i.test(command)) {
    // safeRegex 忽略大小写，这里单独拦掉小写 -v（会进入 verbose 交互/执行模式）。
    return /(?:^|\s)-v(?:\s|$)/.test(command)
  }
  if (/^git\b/i.test(command)) {
    if (/(?:^|\s)(?:--output(?:=|\s|$)|--ext-diff(?:\s|$))/i.test(command)) return true
    if (/^git\s+branch\b/i.test(command)) {
      return /(?:^|\s)(?:-[a-zA-Z]*[dDmMcCuf](?:\s|$)|--(?:delete|move|copy|force|set-upstream-to|unset-upstream|edit-description)(?:=|\s|$))/.test(
        command
      )
    }
    if (/^git\s+remote\b/i.test(command)) {
      return /(?:^|\s)(?:add|remove|rm|rename|set-url|set-head|set-branches|prune)\b/i.test(command)
    }
  }
  return false
}

interface SensitiveEntry {
  path: string
  writeOnly: boolean
}

function sensitiveEntries(): SensitiveEntry[] {
  const home = os.homedir()
  const entries: SensitiveEntry[] = []

  if (home) {
    for (const rel of [
      '.ssh',
      '.aws',
      '.gnupg',
      '.kube',
      '.docker',
      '.npmrc',
      '.netrc',
      '.git-credentials',
      '.mcp-center'
    ]) {
      entries.push({ path: path.join(home, rel), writeOnly: false })
    }
  }

  if (process.platform === 'win32') {
    const winDir = process.env.SystemRoot || 'C:\\Windows'
    entries.push({ path: path.join(winDir, 'System32'), writeOnly: true })
  } else {
    for (const p of [
      '/etc/shadow',
      '/etc/sudoers',
      '/etc/sudoers.d',
      '/private/etc/shadow',
      '/private/etc/sudoers',
      '/private/etc/sudoers.d',
      '/root',
      '/var/root',
      '/Library/Keychains'
    ]) {
      entries.push({ path: p, writeOnly: false })
    }
    for (const p of ['/etc', '/private/etc', '/System']) {
      entries.push({ path: p, writeOnly: true })
    }
  }

  return entries
}

function matchSensitivePath(
  target: string,
  operation: string | undefined,
  explicitRoots: { root: PathRoot; rootPath: string }[],
  cwd: string
): string | null {
  const writing = operation === 'write' || operation === 'delete'
  for (const entry of sensitiveEntries()) {
    if (entry.writeOnly && !writing) continue
    let resolvedSensitive: string
    try {
      resolvedSensitive = resolveRealPath(entry.path, cwd)
    } catch {
      continue
    }
    if (!isInside(resolvedSensitive, target)) continue
    // 若用户显式把该敏感目录（或其子目录）加入 config.roots，尊重显式授权。
    const explicitlyAuthorized = explicitRoots.some(
      ({ rootPath }) => isInside(resolvedSensitive, rootPath) && isInside(rootPath, target)
    )
    if (!explicitlyAuthorized) return resolvedSensitive
  }
  return null
}

/** 目标路径落在一堆授权目录里的哪一档；重叠目录按最具体路径优先，同路径只读优先。 */
function scopeOf(config: PolicyConfig, call: PolicyContext) {
  const targetPath = call.targetPath!
  const cwd = call.cwd
  const operation = call.operation

  let target: string
  try {
    target = resolveRealPath(targetPath, cwd)
  } catch (error) {
    return {
      scope: 'outside' as PathScope,
      result: {
        decision: 'deny' as PolicyDecision,
        reason: `无法安全解析目标路径：${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  const explicitResolved: { root: PathRoot; rootPath: string }[] = []
  for (const root of config.roots) {
    let rootPath: string
    try {
      rootPath = resolveRealPath(root.path, cwd)
    } catch (error) {
      // 只读目录解析失败必须 fail-closed，避免只读保护静默失效；
      // 读写目录失效时跳过，不阻塞其他正常授权目录的访问。
      if (root.mode === 'ro') {
        return {
          scope: 'outside' as PathScope,
          result: {
            decision: 'deny' as PolicyDecision,
            reason: `无法安全解析只读授权目录：${error instanceof Error ? error.message : String(error)}`
          }
        }
      }
      continue
    }
    explicitResolved.push({ root, rootPath })
  }

  if (config.protectSensitivePaths !== false) {
    const blocked = matchSensitivePath(target, operation, explicitResolved, cwd)
    if (blocked) {
      return {
        scope: 'outside' as PathScope,
        result: {
          decision: 'deny' as PolicyDecision,
          reason: `目标位于受保护的敏感路径 ${blocked}，默认禁止访问`
        }
      }
    }
  }

  const mode: RootsMode = config.rootsMode ?? 'dynamic'
  const writing = operation === 'write' || operation === 'delete'

  // 汇总有效候选目录：显式配置 roots + 本会话临时信任 + 动态模式下的本地客户端 roots。
  const candidates: { root: PathRoot; rootPath: string; source: 'config' | 'session' | 'client' }[] = []
  for (const item of explicitResolved) {
    if (isInside(item.rootPath, target)) {
      candidates.push({ ...item, source: 'config' })
    }
  }

  if (mode !== 'unrestricted') {
    for (const dir of call.sessionTrustedRoots ?? []) {
      try {
        const rootPath = resolveRealPath(dir, cwd)
        if (isInside(rootPath, target)) {
          candidates.push({ root: { path: dir, mode: 'rw' }, rootPath, source: 'session' })
        }
      } catch {
        continue
      }
    }

    if (mode === 'dynamic' && config.trustClientRoots !== false && call.clientSource !== 'remote') {
      for (const dir of call.clientRoots ?? []) {
        try {
          const rootPath = resolveRealPath(dir, cwd)
          if (isInside(rootPath, target)) {
            candidates.push({ root: { path: dir, mode: 'rw' }, rootPath, source: 'client' })
          }
        } catch {
          continue
        }
      }
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => {
      const depth = b.rootPath.length - a.rootPath.length
      if (depth !== 0) return depth
      if (a.root.mode === b.root.mode) return 0
      return a.root.mode === 'ro' ? -1 : 1
    })
    const { root, rootPath, source } = candidates[0]
    if (root.mode === 'ro' && writing && config.enforceReadOnlyRoots) {
      return {
        scope: 'readonly' as PathScope,
        result: {
          decision: 'deny' as PolicyDecision,
          reason: `目标位于只读工作区 ${rootPath}，禁止写入或删除`
        }
      }
    }
    const sourceLabel = source === 'client' ? '客户端工作区' : source === 'session' ? '本会话信任目录' : '已授权工作区'
    return {
      scope: (root.mode === 'ro' ? 'readonly' : 'inside') as PathScope,
      result: { decision: 'allow' as PolicyDecision, reason: `目标位于${sourceLabel} ${rootPath}（${root.mode}）` }
    }
  }

  if (mode === 'unrestricted') {
    return {
      scope: 'inside' as PathScope,
      result: {
        decision: 'allow' as PolicyDecision,
        reason: `当前为不限制目录模式，允许访问 ${target}`
      }
    }
  }

  return {
    scope: 'outside' as PathScope,
    result: {
      decision: config.outsideRoots,
      reason: `目标 ${target} 不在任何已授权工作区内`
    }
  }
}

/** 条件全部满足才算命中；调用方给不出某个字段时，依赖它的条件按「不命中」处理。 */
function ruleMatches(rule: PolicyRule, call: CallContext, scope: PathScope | null): boolean {
  const match = rule.match
  if (match.mcp?.length && !match.mcp.some((id) => id === '*' || id === call.serverId)) return false
  if (match.tool?.length && !match.tool.some((pattern) => matchesToolPattern(pattern, call.tool))) return false
  if (match.operation?.length) {
    if (!call.operation || !match.operation.includes(call.operation)) return false
  }
  if (match.command) {
    if (!call.command?.trim()) return false
    const normalized = normalizeCommand(call.command)
    if (rule.decision === 'allow' && hasUnsafeAllowCommand(normalized)) return false
    const regex = safeRegex(match.command)
    if (!regex || !regex.test(normalized)) return false
  }
  if (match.path) {
    if (!scope || match.path !== scope) return false
  }
  return true
}

/** 写得越具体的规则越优先：固定 mcp / 工具 / 操作 / 命令 / 路径各算一分。 */
function specificity(rule: PolicyRule): number {
  const match = rule.match
  let score = 0
  if (match.mcp?.length && !match.mcp.includes('*')) score += 1
  if (match.tool?.length) score += 1
  if (match.operation?.length) score += 1
  if (match.command) score += 1
  if (match.path) score += 1
  return score
}

/** 命中规则里取最严格的一条；同档比具体度，再同档按配置顺序。 */
function selectRule(rules: PolicyRule[], call: CallContext, scope: PathScope | null): PolicyRule | null {
  const matched = rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => rule.enabled !== false && ruleMatches(rule, call, scope))

  if (matched.length === 0) return null
  matched.sort((a, b) => {
    const weight = DECISION_WEIGHT[a.rule.decision] - DECISION_WEIGHT[b.rule.decision]
    if (weight !== 0) return weight
    const detail = specificity(b.rule) - specificity(a.rule)
    if (detail !== 0) return detail
    return a.index - b.index
  })
  return matched[0].rule
}

interface Judgement {
  result: PolicyResult
  steps: ExplainStep[]
}

function strictest(results: PolicyResult[]): PolicyResult {
  return results.reduce((worst, item) =>
    DECISION_WEIGHT[item.decision] < DECISION_WEIGHT[worst.decision] ? item : worst
  )
}

/**
 * 一次调用的完整判定。
 *
 * 顺序固定：结构检查 → 目录边界 → 规则表 → 兜底。任一步给出 deny 都直接收口，
 * 其余结论取最严格者。`explain` 复用同一份结果，所以「试算」与真实调用不会分叉。
 */
function judge(config: PolicyConfig, call: PolicyContext): Judgement {
  const steps: ExplainStep[] = []

  if (!config.enabled) {
    steps.push({ label: '插件开关', decision: 'allow', detail: '策略插件已停用，调用直接放行' })
    return { result: { decision: 'allow', reason: '策略插件已停用，调用直接放行' }, steps }
  }

  const rawCommand = call.command ?? ''
  const command = rawCommand ? normalizeCommand(rawCommand) : ''

  if (call.operation === 'execute' && !command) {
    const result = { decision: 'deny' as PolicyDecision, reason: '命令为空' }
    steps.push({ label: '结构检查', decision: 'deny', detail: result.reason })
    return { result, steps }
  }
  if (
    (call.operation === 'read' || call.operation === 'write' || call.operation === 'delete') &&
    !call.targetPath &&
    (call.serverId === 'files' || !command)
  ) {
    const result = { decision: 'deny' as PolicyDecision, reason: '文件操作缺少目标路径' }
    steps.push({ label: '结构检查', decision: 'deny', detail: result.reason })
    return { result, steps }
  }
  steps.push({ label: '结构检查', decision: 'allow', detail: '参数完整' })

  const boundary = call.targetPath ? scopeOf(config, call) : null
  if (boundary) {
    steps.push({
      label: `目录边界（${boundary.scope}）`,
      decision: boundary.result.decision,
      detail: boundary.result.reason
    })
  }

  const rule = selectRule(config.rules ?? [], call, boundary?.scope ?? null)
  let ruleResult: PolicyResult
  if (rule) {
    // 必须对归一化之前的原始命令检测控制符，避免换行符被压缩成空格而绕过检查。
    // 仅对 execute 类命令检测 Shell 控制符，避免 URL 查询参数（&）或带括号路径误触发。
    const isCompound =
      call.operation === 'execute' && rule.decision === 'allow' && command && containsShellControlSyntax(rawCommand)
    ruleResult = isCompound
      ? {
          decision: 'ask',
          reason: `只读命令包含 Shell 控制符或复合语法，需要人工确认（${rule.id}）`,
          ruleId: rule.id
        }
      : {
          decision: rule.decision,
          reason: rule.note ? `${rule.note}（${rule.id}）` : `命中规则 ${rule.id}`,
          ruleId: rule.id
        }
    steps.push({ label: '规则匹配', decision: ruleResult.decision, detail: ruleResult.reason, ruleId: rule.id })
  } else {
    ruleResult = command
      ? {
          decision: config.defaultDecision,
          reason: `${DECISION_LABEL[config.defaultDecision]}：未命中任何规则（默认结论）`
        }
      : { decision: 'allow', reason: '未命中任何规则，且没有本机细节可判，按放行处理' }
    steps.push({ label: '规则匹配', decision: ruleResult.decision, detail: ruleResult.reason })
  }

  const candidates = [ruleResult, ...(boundary ? [boundary.result] : [])]
  const result = strictest(candidates)
  steps.push({ label: '最终结论', decision: result.decision, detail: result.reason })
  return { result, steps }
}

export function evaluatePolicy(config: PolicyConfig, context: PolicyContext): PolicyResult {
  return judge(config, context).result
}

/** 试算：同样的上下文与规则，只返回结论与过程。 */
export function explainPolicy(config: PolicyConfig, context: PolicyContext): ExplainResult {
  const { result, steps } = judge(config, context)
  return { decision: result.decision, reason: result.reason, ruleId: result.ruleId, steps }
}

function asDecision(value: unknown, fallback: PolicyDecision): PolicyDecision {
  return value === 'allow' || value === 'deny' || value === 'ask' ? value : fallback
}

function asRootsMode(value: unknown, fallback: RootsMode): RootsMode {
  return value === 'dynamic' || value === 'strict' || value === 'unrestricted' ? value : fallback
}

function normalizeMatch(input: PolicyMatch | undefined): PolicyMatch | null {
  if (!input || typeof input !== 'object') return null
  const match: PolicyMatch = {}

  const list = (value: unknown): string[] | undefined => {
    if (!Array.isArray(value)) return undefined
    const items = value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    return items.length > 0 ? items.map((item) => item.trim()) : undefined
  }

  const mcp = list(input.mcp)
  if (mcp) match.mcp = mcp
  const tool = list(input.tool)
  if (tool) match.tool = tool

  if (Array.isArray(input.operation)) {
    const operations = input.operation.filter(
      (item): item is 'read' | 'write' | 'delete' | 'execute' =>
        item === 'read' || item === 'write' || item === 'delete' || item === 'execute'
    )
    if (operations.length > 0) match.operation = operations
  }
  if (typeof input.command === 'string' && input.command.trim()) match.command = input.command.trim()
  if (input.path === 'inside' || input.path === 'outside' || input.path === 'readonly') match.path = input.path

  // 一条没有任何条件的规则会拦下所有调用，属于误配，直接丢掉。
  return Object.keys(match).length > 0 ? match : null
}

export function normalizePolicyConfig(
  input: Partial<PolicyConfig> | undefined,
  cwd: string,
  previousWorkspace?: string
): PolicyConfig {
  const fallback = defaultPolicy(cwd)
  if (!input) return fallback

  // 区分「没提交 roots」与「提交空数组」：后者是用户把授权目录删光了，
  // 应当真的变成空（所有路径判为目录外），而不是被默认工作区根顶回来。
  const submittedRoots = Array.isArray(input.roots) ? input.roots : null
  let roots: PathRoot[] =
    submittedRoots !== null
      ? submittedRoots
          .filter((root): root is PathRoot => Boolean(root && typeof root.path === 'string' && root.path.trim()))
          .map((root) => ({ path: resolveUserPath(root.path, cwd), mode: root.mode === 'ro' ? 'ro' : 'rw' }))
      : fallback.roots

  // 上一次只授权了旧工作区时，跟随 workspace 覆盖，而不是继续守着旧目录。
  if (
    previousWorkspace &&
    path.resolve(previousWorkspace) !== path.resolve(cwd) &&
    roots.length === 1 &&
    roots[0].mode === 'rw' &&
    path.resolve(roots[0].path) === path.resolve(previousWorkspace)
  ) {
    roots = [{ path: cwd, mode: 'rw' }]
  }

  const submitted = Array.isArray(input.rules) ? input.rules : null
  const rules: PolicyRule[] = []
  for (const [index, rule] of (submitted ?? []).entries()) {
    if (!rule || typeof rule !== 'object') continue
    const match = normalizeMatch(rule.match)
    if (!match) continue
    rules.push({
      id: rule.id?.trim() || `rule-${index + 1}`,
      note: rule.note,
      enabled: rule.enabled !== false,
      match,
      decision: asDecision(rule.decision, 'ask')
    })
  }

  // 区分「明确提交空数组」与「未提交/全是非法规则」：前者允许清空规则表，后者回退默认规则。
  const resolvedRules = submitted !== null && submitted.length === 0 ? [] : rules.length > 0 ? rules : fallback.rules

  return {
    version: 2,
    enabled: input.enabled !== false,
    defaultDecision: asDecision(input.defaultDecision, 'ask'),
    rules: resolvedRules,
    roots,
    rootsMode: asRootsMode(input.rootsMode, 'dynamic'),
    trustClientRoots: input.trustClientRoots !== false,
    protectSensitivePaths: input.protectSensitivePaths !== false,
    outsideRoots: asDecision(input.outsideRoots, 'ask'),
    enforceReadOnlyRoots: input.enforceReadOnlyRoots !== false
  }
}

/**
 * 插件实例：核心只通过 PluginHost 拿到它，不再直接 import evaluatePolicy。
 * 配置的默认值与归一化也由插件自己负责，核心不解释 PolicyConfig。
 */
export function createPolicyGuardPlugin(): CenterPlugin<PolicyConfig> {
  return {
    name: 'policy-guard',
    description: '一张规则表同时约束内置执行器与注册的 MCP：按 MCP、工具、命令、路径给出放行 / 询问 / 拒绝',
    version: VERSION,
    config: {
      defaults: ({ workspace }) => defaultPolicy(workspace),
      normalize: (raw, fallback, context) => {
        const patch = raw && typeof raw === 'object' ? (raw as Partial<PolicyConfig>) : {}
        return normalizePolicyConfig({ ...fallback, ...patch }, context.workspace, context.previousWorkspace)
      },
      describe: (config) => ({
        enabled: config.enabled,
        summary: [
          `${config.rules.length} 条规则`,
          ROOTS_MODE_LABEL[config.rootsMode ?? 'dynamic'],
          `未命中：${DECISION_LABEL[config.defaultDecision]}`
        ].join(' · ')
      })
    },
    intercept: (context, config) => evaluatePolicy(config, context),
    explain: (context, config) => explainPolicy(config, context)
  }
}

export const policyGuardPlugin = createPolicyGuardPlugin()

export default policyGuardPlugin
