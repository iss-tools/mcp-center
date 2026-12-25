import type { CallContext, GuardDecision, GuardResult } from '@iss-ai/mcp-center-plugin-sdk'

export type { CenterPlugin } from '@iss-ai/mcp-center-plugin-sdk'

/** 策略语义直接复用插件契约里的通用判定，避免核心与插件各定义一套。 */
export type PolicyDecision = GuardDecision

export type PolicyResult = GuardResult

export type PolicyContext = CallContext

/** 目标路径相对授权目录的位置，由插件算好给规则匹配用。 */
export type PathScope = 'inside' | 'outside' | 'readonly'

/**
 * 目录边界模式：
 * - `dynamic`：动态工作区 + 按需审批（默认：放行已配置 roots + 本会话临时信任 + 本地客户端 roots，其余按 outsideRoots 处理）
 * - `strict`：严格白名单（只认显式配置的 roots 与本会话审批信任，忽略客户端自动上报的 roots）
 * - `unrestricted`：不限制目录（仅保留敏感路径保护与只读目录写保护）
 */
export type RootsMode = 'dynamic' | 'strict' | 'unrestricted'

/**
 * 一条规则的匹配条件，全部为 AND：任一条件不满足即不命中。
 *
 * 字段都是可选的，因为不是每个来源都能给出全部信息——`command` 只有内置执行器
 * 有；`path` 只在调用带了目标路径时才参与。规则写了条件、调用方给不出值时，
 * 这条规则就不命中，而不是报错。
 */
export interface PolicyMatch {
  /** MCP id；`*` 表示全部，留空等价于 `*`。 */
  mcp?: string[]
  /** 工具名模式，支持 `*` / `?`；留空表示该 MCP 的全部工具。 */
  tool?: string[]
  /** 操作类型；留空表示不限。 */
  operation?: ('read' | 'write' | 'delete' | 'execute')[]
  /** 命令正则（大小写不敏感）；只对能给出命令文本的来源有效。 */
  command?: string
  /** 目标路径的位置约束。 */
  path?: PathScope
}

/** 一条策略规则：条件 + 结论。优先级 deny > ask > allow，同档时更具体的胜出。 */
export interface PolicyRule {
  id: string
  note?: string
  enabled?: boolean
  match: PolicyMatch
  decision: PolicyDecision
}

export interface PathRoot {
  path: string
  mode: 'rw' | 'ro'
}

/**
 * v2 配置：内置与外部 MCP 共用一张规则表。
 *
 * `defaultDecision` 只对「能给出本机细节」的调用生效（命令 / 路径），因为那些
 * 调用有东西可判；对注册进来的外部 MCP，规则没命中就放行——否则每次调用都会
 * 变成一次人工确认，实际没法用。
 */
export interface PolicyConfig {
  version: 2
  enabled: boolean
  defaultDecision: PolicyDecision
  rules: PolicyRule[]
  roots: PathRoot[]
  /** 目录边界模式：动态工作区 / 严格白名单 / 不限制目录。 */
  rootsMode: RootsMode
  /** 动态模式下自动信任本地客户端通过 MCP roots/list 声明的工作区目录。 */
  trustClientRoots: boolean
  /** 默认拦截高危敏感路径（~/.ssh、~/.aws、~/.gnupg、~/.mcp-center、系统目录写保护等）。 */
  protectSensitivePaths: boolean
  /** 目标在授权目录之外时的结论。 */
  outsideRoots: PolicyDecision
  /** 只读目录拒绝写入与删除。 */
  enforceReadOnlyRoots: boolean
}

export const DEFAULT_RULES: PolicyRule[] = [
  {
    id: 'deny-destructive-rm',
    note: '递归删除根目录、家目录或通配符',
    enabled: true,
    match: { command: String.raw`\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/\*?|~\/?|\$home\/?|\*)(\s|$)` },
    decision: 'deny'
  },
  {
    id: 'deny-privilege-escalation',
    note: '提权命令需要人工在终端执行',
    enabled: true,
    match: { command: String.raw`(^|\s|&&|\|\|)(sudo|su|doas)\b` },
    decision: 'deny'
  },
  {
    id: 'deny-system-power',
    note: '关机/重启类命令',
    enabled: true,
    match: { command: String.raw`\b(shutdown|reboot|halt|poweroff|init\s+0)\b` },
    decision: 'deny'
  },
  {
    id: 'deny-disk-format',
    note: '磁盘格式化或裸设备写入',
    enabled: true,
    match: { command: String.raw`\b(mkfs|fdisk|diskutil\s+erase|format\s+[a-z]:|dd\s+.*of=/dev/)` },
    decision: 'deny'
  },
  {
    id: 'deny-remote-pipe-shell',
    note: '远程脚本直接管道执行',
    enabled: true,
    match: { command: String.raw`\b(curl|wget)\b[^\n|]*\|\s*(ba|z|fi)?sh\b` },
    decision: 'deny'
  },
  {
    id: 'deny-pipe-shell',
    note: '禁止把任意命令输出管道给 Shell 执行',
    enabled: true,
    match: { command: String.raw`\|\s*(ba|z|fi|da)?sh\b` },
    decision: 'deny'
  },
  {
    id: 'deny-windows-force-delete',
    note: 'Windows 递归强制删除',
    enabled: true,
    match: { command: String.raw`\b(del\s+/[sq]|rd\s+/s|rmdir\s+/s)\b` },
    decision: 'deny'
  },
  {
    id: 'ask-shell-redirection',
    note: 'Shell 重定向写入系统或家目录路径',
    enabled: true,
    match: { command: String.raw`(^|[^>])>{1,2}\s*(\/|~\/|\$home)` },
    decision: 'ask'
  },
  {
    id: 'ask-git-push',
    note: '推送会改动远端仓库',
    enabled: true,
    match: { command: String.raw`\bgit\s+push\b` },
    decision: 'ask'
  },
  {
    id: 'ask-package-install',
    note: '安装依赖可能执行第三方脚本',
    enabled: true,
    match: { command: String.raw`\b(npm|pnpm|yarn)\s+(install|add|remove|uninstall)\b` },
    decision: 'ask'
  },
  {
    id: 'allow-readonly-shell',
    note: '只读浏览类命令',
    enabled: true,
    match: {
      command: String.raw`^(ls|pwd|cd|cat|head|tail|wc|tree|file|stat|du|df|which|whereis|whoami|date|uname|echo)\b`
    },
    decision: 'allow'
  },
  {
    id: 'allow-search',
    note: '只读搜索类命令',
    enabled: true,
    match: { command: String.raw`^(grep|rg|find|fd|sed\s+-n|awk)\b` },
    decision: 'allow'
  },
  {
    id: 'allow-windows-readonly',
    note: 'Windows 只读浏览类命令（cmd.exe）',
    enabled: true,
    match: {
      command: String.raw`^(dir|type|where|ver|cls|more|findstr|sort|fc|tree|tasklist|systeminfo|ipconfig|chcp|pushd)\b`
    },
    decision: 'allow'
  },
  {
    id: 'allow-git-readonly',
    note: 'Git 只读查询',
    enabled: true,
    match: { command: String.raw`^git\s+(status|diff|log|show|branch|remote|rev-parse|ls-files|blame)\b` },
    decision: 'allow'
  },
  {
    id: 'allow-runtime-version',
    note: '运行时版本查询',
    enabled: true,
    match: {
      command: String.raw`^(?:(?:node|npm|pnpm|yarn|go|rustc|cargo|java)\s+(?:-v|--version)|python3?\s+(?:-V|--version))$`
    },
    decision: 'allow'
  },
  {
    id: 'allow-builtin-readonly',
    note: '内置搜索、翻译与本机只读查询',
    enabled: true,
    match: {
      mcp: ['search', 'translate', 'tts', 'barcode', 'apple', 'macos'],
      operation: ['read']
    },
    decision: 'allow'
  }
]

export function defaultPolicy(cwd: string): PolicyConfig {
  return {
    version: 2,
    enabled: true,
    defaultDecision: 'ask',
    rules: DEFAULT_RULES.map((rule) => ({ ...rule, match: { ...rule.match } })),
    roots: [{ path: cwd, mode: 'rw' }],
    rootsMode: 'dynamic',
    trustClientRoots: true,
    protectSensitivePaths: true,
    outsideRoots: 'ask',
    enforceReadOnlyRoots: true
  }
}
