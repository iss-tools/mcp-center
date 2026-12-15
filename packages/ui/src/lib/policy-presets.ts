import { useI18n } from '@/composables/useI18n'
import type { MessageKey } from '@/i18n/messages'
import type { PolicyRule } from '@/types'

export interface PolicyPreset {
  id: string
  nameKey: MessageKey
  descriptionKey: MessageKey
  tone: 'danger' | 'warn' | 'safe' | 'neutral'
  rules: PolicyRule[]
}

export interface PresetStatus {
  total: number
  matched: number
  state: 'full' | 'partial' | 'off'
}

const RULE_NOTE_KEYS: Record<string, MessageKey> = {
  'deny-destructive-rm': 'policy.ruleNote.deny-destructive-rm',
  'deny-privilege-escalation': 'policy.ruleNote.deny-privilege-escalation',
  'deny-system-power': 'policy.ruleNote.deny-system-power',
  'deny-disk-format': 'policy.ruleNote.deny-disk-format',
  'deny-remote-pipe-shell': 'policy.ruleNote.deny-remote-pipe-shell',
  'deny-pipe-shell': 'policy.ruleNote.deny-pipe-shell',
  'deny-windows-force-delete': 'policy.ruleNote.deny-windows-force-delete',
  'preset-safety-chmod-root': 'policy.ruleNote.preset-safety-chmod-root',
  'preset-ws-outside-deny': 'policy.ruleNote.preset-ws-outside-deny',
  'preset-ws-shell-parent-traversal': 'policy.ruleNote.preset-ws-shell-parent-traversal',
  'preset-ws-shell-escape-dir': 'policy.ruleNote.preset-ws-shell-escape-dir',
  'preset-ws-shell-abs-mutate': 'policy.ruleNote.preset-ws-shell-abs-mutate',
  'preset-net-http': 'policy.ruleNote.preset-net-http',
  'preset-net-remote': 'policy.ruleNote.preset-net-remote',
  'preset-secret-files-delete': 'policy.ruleNote.preset-secret-files-delete',
  'preset-secret-cmd-creds': 'policy.ruleNote.preset-secret-cmd-creds',
  'preset-git-force-main': 'policy.ruleNote.preset-git-force-main',
  'preset-git-history-rewrite': 'policy.ruleNote.preset-git-history-rewrite',
  'preset-git-mcp-write': 'policy.ruleNote.preset-git-mcp-write',
  'preset-pkg-publish': 'policy.ruleNote.preset-pkg-publish',
  'preset-pkg-install': 'policy.ruleNote.preset-pkg-install',
  'preset-infra-destroy': 'policy.ruleNote.preset-infra-destroy',
  'preset-infra-apply': 'policy.ruleNote.preset-infra-apply',
  'preset-db-drop': 'policy.ruleNote.preset-db-drop',
  'preset-db-mutate': 'policy.ruleNote.preset-db-mutate',
  'preset-dev-test-build': 'policy.ruleNote.preset-dev-test-build',
  'preset-dev-tools': 'policy.ruleNote.preset-dev-tools',
  'preset-dev-git-destructive': 'policy.ruleNote.preset-dev-git-destructive',
  'preset-ro-files-write': 'policy.ruleNote.preset-ro-files-write',
  'preset-ro-git-commit': 'policy.ruleNote.preset-ro-git-commit'
}

/**
 * 常用场景规则包：底层仍是标准 PolicyRule[]，通过稳定 id 识别启用状态，
 * 不改变配置文件结构，启用后单条规则仍可继续编辑或删改。
 */
export const POLICY_PRESETS: PolicyPreset[] = [
  {
    id: 'safety-baseline',
    nameKey: 'policy.preset.safety-baseline.name',
    descriptionKey: 'policy.preset.safety-baseline.desc',
    tone: 'danger',
    rules: [
      {
        id: 'deny-destructive-rm',
        enabled: true,
        match: { command: String.raw`\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/\*?|~\/?|\$home\/?|\*)(\s|$)` },
        decision: 'deny'
      },
      {
        id: 'deny-privilege-escalation',
        enabled: true,
        match: { command: String.raw`(^|\s|&&|\|\|)(sudo|su|doas)\b` },
        decision: 'deny'
      },
      {
        id: 'deny-system-power',
        enabled: true,
        match: { command: String.raw`\b(shutdown|reboot|halt|poweroff|init\s+0)\b` },
        decision: 'deny'
      },
      {
        id: 'deny-disk-format',
        enabled: true,
        match: { command: String.raw`\b(mkfs|fdisk|diskutil\s+erase|format\s+[a-z]:|dd\s+.*of=/dev/)` },
        decision: 'deny'
      },
      {
        id: 'deny-remote-pipe-shell',
        enabled: true,
        match: { command: String.raw`\b(curl|wget)\b[^\n|]*\|\s*(ba|z|fi)?sh\b` },
        decision: 'deny'
      },
      {
        id: 'deny-pipe-shell',
        enabled: true,
        match: { command: String.raw`\|\s*(ba|z|fi|da)?sh\b` },
        decision: 'deny'
      },
      {
        id: 'deny-windows-force-delete',
        enabled: true,
        match: { command: String.raw`\b(del\s+/[sq]|rd\s+/s|rmdir\s+/s)\b` },
        decision: 'deny'
      },
      {
        id: 'preset-safety-chmod-root',
        enabled: true,
        match: { command: String.raw`\bchmod\s+(-[a-z]*R[a-z]*\s+)?777\s+(\/|~|\$home)(\s|$)` },
        decision: 'deny'
      }
    ]
  },
  {
    id: 'workspace-isolation',
    nameKey: 'policy.preset.workspace-isolation.name',
    descriptionKey: 'policy.preset.workspace-isolation.desc',
    tone: 'danger',
    rules: [
      {
        id: 'preset-ws-outside-deny',
        enabled: true,
        match: { path: 'outside' },
        decision: 'deny'
      },
      {
        id: 'preset-ws-shell-parent-traversal',
        enabled: true,
        match: { mcp: ['shell'], command: String.raw`(^|[\s"'=:/;(&|])\.\.([/\\]|$)` },
        decision: 'deny'
      },
      {
        id: 'preset-ws-shell-escape-dir',
        enabled: true,
        match: { mcp: ['shell'], command: String.raw`\b(cd|pushd)\s+([/~]|\$home\b|\.\.)` },
        decision: 'deny'
      },
      {
        id: 'preset-ws-shell-abs-mutate',
        enabled: true,
        match: {
          mcp: ['shell'],
          command: String.raw`\b(rm|mv|cp|chmod|chown|ln|unlink|rmdir|tee)\b[^\n]*(\s(~\/?|\/(?!dev\/null\b)[^\s]+|\$home\b))`
        },
        decision: 'deny'
      }
    ]
  },
  {
    id: 'network-guard',
    nameKey: 'policy.preset.network-guard.name',
    descriptionKey: 'policy.preset.network-guard.desc',
    tone: 'danger',
    rules: [
      {
        id: 'preset-net-http',
        enabled: true,
        match: { command: String.raw`\b(curl|wget|http|xh)\b` },
        decision: 'deny'
      },
      {
        id: 'preset-net-remote',
        enabled: true,
        match: { command: String.raw`\b(ssh|scp|sftp|rsync|nc|ncat|telnet)\b` },
        decision: 'deny'
      }
    ]
  },
  {
    id: 'secrets-guard',
    nameKey: 'policy.preset.secrets-guard.name',
    descriptionKey: 'policy.preset.secrets-guard.desc',
    tone: 'warn',
    rules: [
      {
        id: 'preset-secret-files-delete',
        enabled: true,
        match: { mcp: ['files'], tool: ['fs_delete'] },
        decision: 'ask'
      },
      {
        id: 'preset-secret-cmd-creds',
        enabled: true,
        match: {
          command: String.raw`(\.env(\.[a-z0-9_-]+)?|~?\/\.ssh\/|~?\/\.aws\/|~?\/\.kube\/|id_rsa|id_ed25519|\.npmrc|\.pypirc)\b`
        },
        decision: 'deny'
      }
    ]
  },
  {
    id: 'git-guard',
    nameKey: 'policy.preset.git-guard.name',
    descriptionKey: 'policy.preset.git-guard.desc',
    tone: 'warn',
    rules: [
      {
        id: 'preset-git-force-main',
        enabled: true,
        match: {
          command: String.raw`\bgit\s+push\b[^\n]*((--force|-f)\b[^\n]*\b(main|master)\b|--delete\b|:(main|master)\b)`
        },
        decision: 'deny'
      },
      {
        id: 'preset-git-history-rewrite',
        enabled: true,
        match: { command: String.raw`\bgit\s+(rebase|merge|cherry-pick|reset|clean|tag\s+-d)\b` },
        decision: 'ask'
      },
      {
        id: 'preset-git-mcp-write',
        enabled: true,
        match: { mcp: ['git'], tool: ['git_commit', 'git_branch'] },
        decision: 'ask'
      }
    ]
  },
  {
    id: 'package-guard',
    nameKey: 'policy.preset.package-guard.name',
    descriptionKey: 'policy.preset.package-guard.desc',
    tone: 'warn',
    rules: [
      {
        id: 'preset-pkg-publish',
        enabled: true,
        match: { command: String.raw`\b((npm|pnpm|yarn|cargo)\s+publish|twine\s+upload|gh\s+release\s+create)\b` },
        decision: 'deny'
      },
      {
        id: 'preset-pkg-install',
        enabled: true,
        match: {
          command: String.raw`\b(npm|pnpm|yarn|pip3?|uv\s+pip|brew|cargo)\s+(install|add|remove|uninstall|upgrade|update)\b`
        },
        decision: 'ask'
      }
    ]
  },
  {
    id: 'infra-guard',
    nameKey: 'policy.preset.infra-guard.name',
    descriptionKey: 'policy.preset.infra-guard.desc',
    tone: 'danger',
    rules: [
      {
        id: 'preset-infra-destroy',
        enabled: true,
        match: {
          command: String.raw`\b(docker\s+(system\s+prune|rm\s+-f|rmi\s+-f|volume\s+rm)|kubectl\s+delete|helm\s+uninstall|terraform\s+destroy)\b`
        },
        decision: 'deny'
      },
      {
        id: 'preset-infra-apply',
        enabled: true,
        match: {
          command: String.raw`\b(kubectl\s+(apply|patch|scale|rollout)|terraform\s+apply|docker\s+compose\s+(up|down))\b`
        },
        decision: 'ask'
      }
    ]
  },
  {
    id: 'db-guard',
    nameKey: 'policy.preset.db-guard.name',
    descriptionKey: 'policy.preset.db-guard.desc',
    tone: 'danger',
    rules: [
      {
        id: 'preset-db-drop',
        enabled: true,
        match: { command: String.raw`\b(drop\s+(database|schema|table)|truncate\s+table|flushall|flushdb)\b` },
        decision: 'deny'
      },
      {
        id: 'preset-db-mutate',
        enabled: true,
        match: {
          command: String.raw`\b(delete\s+from|prisma\s+migrate\s+reset|prisma\s+db\s+push\s+--force-reset|drizzle-kit\s+push)\b`
        },
        decision: 'ask'
      }
    ]
  },
  {
    id: 'dev-productivity',
    nameKey: 'policy.preset.dev-productivity.name',
    descriptionKey: 'policy.preset.dev-productivity.desc',
    tone: 'safe',
    rules: [
      {
        id: 'preset-dev-test-build',
        enabled: true,
        match: {
          command: String.raw`^(npm|pnpm|yarn)\s+(test|run\s+(test|lint|build|typecheck|check|format:check)|lint|typecheck|build)\b`
        },
        decision: 'allow'
      },
      {
        id: 'preset-dev-tools',
        enabled: true,
        match: {
          command: String.raw`^(vitest|jest|pytest|tsc|eslint|prettier\s+--check|go\s+test|cargo\s+(test|check))\b`
        },
        decision: 'allow'
      },
      {
        id: 'preset-dev-git-destructive',
        enabled: true,
        match: { command: String.raw`\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|push\s+.*(-f|--force))\b` },
        decision: 'ask'
      }
    ]
  },
  {
    id: 'strict-readonly',
    nameKey: 'policy.preset.strict-readonly.name',
    descriptionKey: 'policy.preset.strict-readonly.desc',
    tone: 'neutral',
    rules: [
      {
        id: 'preset-ro-files-write',
        enabled: true,
        match: { mcp: ['files'], operation: ['write', 'delete'] },
        decision: 'deny'
      },
      {
        id: 'preset-ro-git-commit',
        enabled: true,
        match: { mcp: ['git'], tool: ['git_commit', 'git_branch'] },
        decision: 'deny'
      }
    ]
  }
]

function cloneRule(rule: PolicyRule): PolicyRule {
  const { t } = useI18n()
  const noteKey = RULE_NOTE_KEYS[rule.id]
  return {
    ...rule,
    ...(noteKey ? { note: t(noteKey) } : {}),
    match: {
      ...rule.match,
      ...(rule.match.mcp ? { mcp: [...rule.match.mcp] } : {}),
      ...(rule.match.tool ? { tool: [...rule.match.tool] } : {}),
      ...(rule.match.operation ? { operation: [...rule.match.operation] } : {})
    }
  }
}

export function presetStatus(preset: PolicyPreset, rules: PolicyRule[]): PresetStatus {
  const existing = new Set(rules.map((rule) => rule.id))
  const matched = preset.rules.filter((rule) => existing.has(rule.id)).length
  const total = preset.rules.length
  const state = matched === 0 ? 'off' : matched === total ? 'full' : 'partial'
  return { total, matched, state }
}

export function applyPreset(preset: PolicyPreset, rules: PolicyRule[]): PolicyRule[] {
  const existing = new Set(rules.map((rule) => rule.id))
  const additions = preset.rules.filter((rule) => !existing.has(rule.id)).map(cloneRule)
  return [...additions, ...rules]
}

export function removePreset(preset: PolicyPreset, rules: PolicyRule[]): PolicyRule[] {
  const ids = new Set(preset.rules.map((rule) => rule.id))
  return rules.filter((rule) => !ids.has(rule.id))
}

export function togglePreset(preset: PolicyPreset, rules: PolicyRule[]): PolicyRule[] {
  const { state } = presetStatus(preset, rules)
  return state === 'full' ? removePreset(preset, rules) : applyPreset(preset, rules)
}
