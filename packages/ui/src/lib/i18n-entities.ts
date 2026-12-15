import { useI18n } from '@/composables/useI18n'
import type { MessageKey } from '@/i18n/messages'
import { decisionLabel } from '@/lib/utils'
import type { PolicyConfig } from '@/types'

const BUILTIN_DEFAULTS: Record<
  string,
  {
    nameKey: MessageKey
    descKey: MessageKey
    defaultNames: readonly string[]
    defaultDescs: readonly string[]
  }
> = {
  center: {
    nameKey: 'builtin.mcp.center.name',
    descKey: 'builtin.mcp.center.desc',
    defaultNames: ['中心诊断', 'center'],
    defaultDescs: ['探活、查看中心状态与策略结论']
  },
  files: {
    nameKey: 'builtin.mcp.files.name',
    descKey: 'builtin.mcp.files.desc',
    defaultNames: ['文件工具集', 'files'],
    defaultDescs: ['读、写、编辑、删除与列目录，写操作受策略插件约束']
  },
  git: {
    nameKey: 'builtin.mcp.git.name',
    descKey: 'builtin.mcp.git.desc',
    defaultNames: ['Git 工具集', 'git'],
    defaultDescs: [
      '状态、差异、日志、分支与提交，命令同样经过策略判定',
      '状态、差异、日志、分支与提交，操作同样经过策略判定'
    ]
  },
  shell: {
    nameKey: 'builtin.mcp.shell.name',
    descKey: 'builtin.mcp.shell.desc',
    defaultNames: ['命令工具集', 'shell'],
    defaultDescs: [
      '前台执行与后台任务，超时与输出裁剪由中心统一控制',
      '前台执行与后台任务，超时与输出裁剪由本地服务统一控制'
    ]
  }
}

export function localizedServerName(server: { id: string; name?: string; transport?: string }): string {
  const { t } = useI18n()
  const entry = BUILTIN_DEFAULTS[server.id]
  const raw = server.name?.trim()
  if (entry && (!server.transport || server.transport === 'builtin')) {
    if (!raw || entry.defaultNames.includes(raw)) {
      return t(entry.nameKey)
    }
  }
  return raw || server.id
}

export function localizedServerDesc(server: { id: string; description?: string; transport?: string }): string {
  const { t } = useI18n()
  const entry = BUILTIN_DEFAULTS[server.id]
  const raw = server.description?.trim()
  if (entry && (!server.transport || server.transport === 'builtin')) {
    if (!raw || entry.defaultDescs.includes(raw)) {
      return t(entry.descKey)
    }
  }
  return raw || ''
}

export function localizedPluginDesc(plugin: { name: string; description?: string }): string {
  const { t } = useI18n()
  if (plugin.name === 'policy-guard') {
    return t('plugins.policyGuard.desc')
  }
  return plugin.description ?? ''
}

export function localizedPluginSummary(
  plugin: { name: string; summary?: string },
  config?: PolicyConfig
): string | undefined {
  const { t } = useI18n()
  if (plugin.name === 'policy-guard' && config) {
    return t('plugins.policyGuard.summary', {
      rules: config.rules.length,
      roots: config.roots.length,
      decision: decisionLabel(config.defaultDecision)
    })
  }
  return plugin.summary
}
