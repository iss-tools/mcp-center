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
  },
  search: {
    nameKey: 'builtin.mcp.search.name',
    descKey: 'builtin.mcp.search.desc',
    defaultNames: ['网页搜索工具集', 'search'],
    defaultDescs: ['多引擎联网搜索与网页正文提取，支持免 Key 开箱即用与自动降级']
  },
  translate: {
    nameKey: 'builtin.mcp.translate.name',
    descKey: 'builtin.mcp.translate.desc',
    defaultNames: ['翻译工具集', 'translate'],
    defaultDescs: ['免 Key 多引擎文本与批量翻译、语种检测与语言清单，支持 Google / Edge 自动降级与本地缓存']
  },
  tts: {
    nameKey: 'builtin.mcp.tts.name',
    descKey: 'builtin.mcp.tts.desc',
    defaultNames: ['语音合成工具集', 'tts'],
    defaultDescs: ['免 Key Edge TTS 完整神经发音人过滤、语速语调控制、单条/批量音频合成与 SRT 字幕双向配音']
  },
  barcode: {
    nameKey: 'builtin.mcp.barcode.name',
    descKey: 'builtin.mcp.barcode.desc',
    defaultNames: ['条码与二维码工具集', 'barcode'],
    defaultDescs: ['离线二维码与 13 种 1D/2D 条码生成、图像扫码识别、Wi-Fi/名片/TOTP 载荷构建、批量制码与校验位计算']
  },
  apple: {
    nameKey: 'builtin.mcp.apple.name',
    descKey: 'builtin.mcp.apple.desc',
    defaultNames: ['Apple 应用工具集', 'apple'],
    defaultDescs: [
      'macOS 本地应用工具集（Numbers / Pages / Keynote / 备忘录 / 邮件 / 日历 / 提醒事项 / 通讯录，纯 TS + osascript）'
    ]
  },
  macos: {
    nameKey: 'builtin.mcp.macos.name',
    descKey: 'builtin.mcp.macos.desc',
    defaultNames: ['macOS 系统工具集', 'macos'],
    defaultDescs: [
      'Vision OCR/二维码、PDFKit、剪贴板、通知、快捷指令、Finder 选区、浏览器标签页、sips/textutil 转换与系统控制'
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
