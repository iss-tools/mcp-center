import fs from 'node:fs/promises'
import path from 'node:path'
import { moveToTrashAsync, type McpDeps, type McpPackage } from '@iss-ai/mcp-center-core'
import { adaptToolMap, authorizePath, fail, realPathFor, resolvePath, shellQuote } from '@iss-ai/mcp-center-mcp-kit'
import { fsToolMap, type FsContext } from '@iss-ai/mcp-center-mcp-files'
import { gitToolMap, type GitContext } from '@iss-ai/mcp-center-mcp-git'
import { shellToolMap, type ShellContext } from '@iss-ai/mcp-center-mcp-shell'
import { webToolMap, type WebContext } from '@iss-ai/mcp-center-mcp-search'
import { centerHome } from '@iss-ai/mcp-center-shared/node'
import { translateToolMap, type TranslateContext } from '@iss-ai/mcp-center-mcp-translate'
import { createEdgeTtsEngine, ttsToolMap, type EdgeTtsEngine, type TtsContext } from '@iss-ai/mcp-center-mcp-tts'
import { barcodeToolMap, type BarcodeContext } from '@iss-ai/mcp-center-mcp-barcode'
import { appleToolMap, type AppleContext } from '@iss-ai/mcp-center-mcp-apple'
import { macosToolMap, type MacOsContext } from '@iss-ai/mcp-center-mcp-macos'
import { proxyFetch } from './proxied-fetch.js'
import { getSharedTranslator } from './translate.js'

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

function extractFirstPathArg(args: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const val = args[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim()
    }
  }
  return undefined
}

function buildSearchAuthCommand(toolName: string, args: Record<string, unknown>): string {
  if (toolName === 'web_search') {
    const q = typeof args.query === 'string' ? args.query.trim() : ''
    return q ? `web_search ${shellQuote(q)}` : 'web_search'
  }
  if (toolName === 'web_fetch') {
    const urls = Array.isArray(args.urls)
      ? args.urls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
      : []
    return urls.length > 0 ? `web_fetch ${urls.map((u) => shellQuote(u.trim())).join(' ')}` : 'web_fetch'
  }
  return toolName
}

function buildMacOsAuthCommand(toolName: string, args: Record<string, unknown>, targetPath?: string): string {
  if (toolName === 'macos_shortcuts_run' && typeof args.name === 'string') {
    return `shortcuts run ${shellQuote(args.name.trim())}`
  }
  if (toolName === 'macos_browser_open' && typeof args.url === 'string') {
    return `open ${shellQuote(args.url.trim())}`
  }
  if (toolName === 'macos_app_open' && typeof args.app === 'string') {
    const parts = ['open -a', shellQuote(args.app.trim())]
    if (typeof args.target === 'string' && args.target.trim()) parts.push(shellQuote(args.target.trim()))
    return parts.join(' ')
  }
  if (toolName === 'macos_app_quit' && typeof args.app === 'string') {
    return `quit ${shellQuote(args.app.trim())}`
  }
  return targetPath ? `${toolName} ${shellQuote(targetPath)}` : toolName
}

export const searchMcp: McpPackage = adaptToolMap<WebContext>(webToolMap, {
  id: 'search',
  name: '网页搜索工具集',
  description: '多引擎联网搜索与网页正文提取，支持免 Key 开箱即用与自动降级',
  guardFields: ['operation', 'command'],
  createContext: (deps) => ({
    env: deps.env?.(),
    timeoutMs: deps.shellTimeoutMs(),
    maxOutputChars: deps.maxOutputChars()
  }),
  async beforeExecute(toolName, schema, args, deps) {
    await deps.authorize({
      operation: schema.operation,
      cwd: deps.workspace(),
      command: buildSearchAuthCommand(toolName, args),
      tool: toolName,
      serverId: deps.serverId
    })
  }
})

function buildTranslateAuthCommand(toolName: string, args: Record<string, unknown>): string {
  const targetLang = typeof args.targetLang === 'string' && args.targetLang.trim() ? args.targetLang.trim() : ''
  return targetLang ? `${toolName} ${shellQuote(targetLang)}` : toolName
}

export const translateMcp: McpPackage = adaptToolMap<TranslateContext>(translateToolMap, {
  id: 'translate',
  name: '翻译工具集',
  description: '免 Key 多引擎文本与批量翻译、语种检测与语言清单，支持 Google / Edge 自动降级与本地缓存',
  guardFields: ['operation', 'command'],
  createContext: () => ({
    translator: getSharedTranslator()
  }),
  async beforeExecute(toolName, schema, args, deps) {
    await deps.authorize({
      operation: schema.operation,
      cwd: deps.workspace(),
      command: buildTranslateAuthCommand(toolName, args),
      tool: toolName,
      serverId: deps.serverId
    })
  }
})

let sharedServerTtsEngine: EdgeTtsEngine | null = null
let sharedServerTtsCacheFile: string | null = null

function getSharedServerTtsEngine(): EdgeTtsEngine {
  const cacheFile = path.join(centerHome(), 'cache', 'edge-tts-voices.json')
  if (!sharedServerTtsEngine || sharedServerTtsCacheFile !== cacheFile) {
    sharedServerTtsCacheFile = cacheFile
    sharedServerTtsEngine = createEdgeTtsEngine({
      fetchImpl: proxyFetch,
      voiceCacheFile: cacheFile
    })
  }
  return sharedServerTtsEngine
}

function collectTtsWritePaths(args: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const key of ['outputPath', 'outputDir', 'subtitlePath', 'mergedOutputPath', 'mergedSubtitlePath']) {
    const val = args[key]
    if (typeof val === 'string' && val.trim().length > 0) out.push(val.trim())
  }
  if (Array.isArray(args.items)) {
    for (const item of args.items) {
      if (!item || typeof item !== 'object') continue
      for (const key of ['outputPath', 'subtitlePath']) {
        const val = (item as Record<string, unknown>)[key]
        if (typeof val === 'string' && val.trim().length > 0) out.push(val.trim())
      }
    }
  }
  return out
}

export const ttsMcp: McpPackage = adaptToolMap<TtsContext>(ttsToolMap, {
  id: 'tts',
  name: '语音合成工具集',
  description: '免 Key Edge TTS 完整神经发音人过滤、语速语调控制、单条/批量音频合成与 SRT 字幕双向配音',
  guardFields: ['operation', 'command', 'path'],
  createContext: (deps) => ({
    workspace: deps.workspace(),
    engine: getSharedServerTtsEngine(),
    timeoutMs: deps.shellTimeoutMs()
  }),
  async beforeExecute(toolName, schema, args, deps) {
    const workspace = deps.workspace()
    const readPath = extractFirstPathArg(args, ['srtPath'])
    const writePaths = Array.from(new Set(collectTtsWritePaths(args).map((p) => realPathFor(p, workspace))))

    if (readPath) {
      const resolvedRead = realPathFor(readPath, workspace)
      await deps.authorize({
        operation: 'read',
        cwd: workspace,
        command: `${toolName} ${shellQuote(resolvedRead)}`,
        targetPath: resolvedRead,
        tool: toolName,
        serverId: deps.serverId
      })
    }

    if (writePaths.length > 0) {
      for (const targetPath of writePaths) {
        await deps.authorize({
          operation: 'write',
          cwd: workspace,
          command: `${toolName} ${shellQuote(targetPath)}`,
          targetPath,
          tool: toolName,
          serverId: deps.serverId
        })
      }
      return
    }

    if (!readPath) {
      await deps.authorize({
        operation: schema.operation,
        cwd: workspace,
        command: toolName,
        tool: toolName,
        serverId: deps.serverId
      })
    }
  },
  formatResult: formatMcpResultWithImage
})

function tryRegisterTempFile(
  deps: McpDeps | undefined,
  record: Record<string, unknown>,
  img?: { data: string; mimeType: string }
): void {
  const store = deps?.tempFiles
  if (!store || !store.enabled) return
  try {
    const candidatePath = ['outputPath', 'printSheetPath', 'mergedOutputPath', 'file']
      .map((key) => record[key])
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
    if (candidatePath) {
      const registered = store.registerExistingFile(candidatePath, { bucket: 'artifacts' })
      record.fileId = registered.fileId
      record.downloadUrl = registered.downloadUrl
      record.expiresAt = registered.expiresAt
    } else if (img) {
      const saved = store.saveArtifact({
        data: Buffer.from(img.data, 'base64'),
        mimeType: img.mimeType
      })
      record.fileId = saved.fileId
      record.downloadUrl = saved.downloadUrl
      record.expiresAt = saved.expiresAt
    }

    // 批量导出结果（如 barcode / tts 批量制码/配音）逐项登记临时下载链接
    for (const listKey of ['files', 'results'] as const) {
      const list = record[listKey]
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue
        const row = item as Record<string, unknown>
        if (typeof row.fileId === 'string' && typeof row.downloadUrl === 'string') continue
        const itemPath = ['outputPath', 'file', 'path']
          .map((key) => row[key])
          .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
        if (!itemPath) continue
        try {
          const registered = store.registerExistingFile(itemPath, { bucket: 'artifacts' })
          row.fileId = registered.fileId
          row.downloadUrl = registered.downloadUrl
          row.expiresAt = registered.expiresAt
        } catch (err) {
          deps?.log?.({
            level: 'warn',
            tool: 'temp-files',
            serverId: deps.serverId,
            operation: 'write',
            message: `批量产物登记临时下载失败（${itemPath}）：${err instanceof Error ? err.message : String(err)}`
          })
        }
      }
    }
  } catch (err) {
    // 临时文件登记失败不影响主工具返回值，但记录告警便于排查
    deps?.log?.({
      level: 'warn',
      tool: 'temp-files',
      serverId: deps.serverId,
      operation: 'write',
      message: `产物登记临时下载失败：${err instanceof Error ? err.message : String(err)}`
    })
  }
}

function formatMcpResultWithImage(result: unknown, deps?: McpDeps) {
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const record = result as Record<string, unknown>
    if ('__mcpImage' in record) {
      const img = record.__mcpImage as { data?: unknown; mimeType?: unknown } | undefined
      if (img && typeof img.data === 'string' && typeof img.mimeType === 'string') {
        const rest = { ...record }
        delete rest.__mcpImage
        tryRegisterTempFile(deps, rest, { data: img.data, mimeType: img.mimeType })
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify(rest, null, 2) },
            { type: 'image' as const, data: img.data, mimeType: img.mimeType }
          ],
          structuredContent: rest
        }
      }
    }
    const rest = { ...record }
    tryRegisterTempFile(deps, rest)
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(rest, null, 2) }],
      structuredContent: rest
    }
  }
  return {
    content: [
      {
        type: 'text' as const,
        text: typeof result === 'string' ? result : JSON.stringify(result, null, 2)
      }
    ]
  }
}

function collectBarcodeReadPaths(args: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const key of ['imagePath', 'dir']) {
    const val = args[key]
    if (typeof val === 'string' && val.trim().length > 0) out.push(val.trim())
  }
  if (Array.isArray(args.imagePaths)) {
    for (const p of args.imagePaths) {
      if (typeof p === 'string' && p.trim().length > 0) out.push(p.trim())
    }
  }
  return out
}

function collectBarcodeWritePaths(args: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const key of ['outputPath', 'outputDir', 'printSheetPath']) {
    const val = args[key]
    if (typeof val === 'string' && val.trim().length > 0) out.push(val.trim())
  }
  if (Array.isArray(args.items)) {
    for (const item of args.items) {
      if (!item || typeof item !== 'object') continue
      const val = (item as Record<string, unknown>).outputPath
      if (typeof val === 'string' && val.trim().length > 0) out.push(val.trim())
    }
  }
  return out
}

export const barcodeMcp: McpPackage = adaptToolMap<BarcodeContext>(barcodeToolMap, {
  id: 'barcode',
  name: '条码与二维码工具集',
  description: '离线二维码与 13 种 1D/2D 条码生成、图像扫码识别、Wi-Fi/名片/TOTP 载荷构建、批量制码与校验位计算',
  guardFields: ['operation', 'command', 'path'],
  createContext: (deps) => ({
    workspace: deps.workspace()
  }),
  async beforeExecute(toolName, schema, args, deps) {
    const workspace = deps.workspace()
    const readPaths = Array.from(new Set(collectBarcodeReadPaths(args).map((p) => realPathFor(p, workspace))))
    const writePaths = Array.from(new Set(collectBarcodeWritePaths(args).map((p) => realPathFor(p, workspace))))

    for (const targetPath of readPaths) {
      await deps.authorize({
        operation: 'read',
        cwd: workspace,
        command: `${toolName} ${shellQuote(targetPath)}`,
        targetPath,
        tool: toolName,
        serverId: deps.serverId
      })
    }

    if (writePaths.length > 0) {
      for (const targetPath of writePaths) {
        await deps.authorize({
          operation: 'write',
          cwd: workspace,
          command: `${toolName} ${shellQuote(targetPath)}`,
          targetPath,
          tool: toolName,
          serverId: deps.serverId
        })
      }
      return
    }

    if (readPaths.length === 0) {
      await deps.authorize({
        operation: schema.operation,
        cwd: workspace,
        command: toolName,
        tool: toolName,
        serverId: deps.serverId
      })
    }
  },
  formatResult: formatMcpResultWithImage
})

export const appleMcp: McpPackage = adaptToolMap<AppleContext>(appleToolMap, {
  id: 'apple',
  name: 'Apple 应用工具集',
  description:
    'macOS 本地应用工具集（Numbers / Pages / Keynote / 备忘录 / 邮件 / 日历 / 提醒事项 / 通讯录，纯 TS + osascript）',
  guardFields: ['operation', 'command', 'path'],
  createContext: (deps) => ({
    workspace: deps.workspace(),
    timeoutMs: deps.shellTimeoutMs(),
    maxOutputChars: deps.maxOutputChars()
  }),
  async beforeExecute(toolName, schema, args, deps) {
    const workspace = deps.workspace()
    const rawPath = extractFirstPathArg(args, ['file', 'dest', 'outputDir'])
    const targetPath = rawPath ? realPathFor(rawPath, workspace) : undefined
    await deps.authorize({
      operation: schema.operation,
      cwd: workspace,
      command: targetPath ? `${toolName} ${shellQuote(targetPath)}` : toolName,
      ...(targetPath ? { targetPath } : {}),
      tool: toolName,
      serverId: deps.serverId
    })
  }
})

export const macosMcp: McpPackage = adaptToolMap<MacOsContext>(macosToolMap, {
  id: 'macos',
  name: 'macOS 系统工具集',
  description:
    'Vision OCR/二维码、PDFKit、剪贴板、通知、快捷指令、Finder 选区、浏览器标签页、sips/textutil 转换与系统控制',
  guardFields: ['operation', 'command', 'path'],
  createContext: (deps) => ({
    workspace: deps.workspace(),
    timeoutMs: deps.shellTimeoutMs(),
    maxOutputChars: deps.maxOutputChars()
  }),
  async beforeExecute(toolName, schema, args, deps) {
    const workspace = deps.workspace()
    const rawPath = extractFirstPathArg(args, ['file', 'path', 'dest', 'outputDir', 'dir'])
    const nonUrlTarget =
      !rawPath && typeof args.target === 'string' && args.target.trim() && !/^https?:\/\//i.test(args.target.trim())
        ? args.target.trim()
        : undefined
    const candidate = rawPath ?? nonUrlTarget
    const targetPath = candidate ? realPathFor(candidate, workspace) : undefined
    await deps.authorize({
      operation: schema.operation,
      cwd: workspace,
      command: buildMacOsAuthCommand(toolName, args, targetPath),
      ...(targetPath ? { targetPath } : {}),
      tool: toolName,
      serverId: deps.serverId
    })
  },
  formatResult: formatMcpResultWithImage
})

export const builtinMcps: McpPackage[] = [
  filesMcp,
  shellMcp,
  gitMcp,
  searchMcp,
  translateMcp,
  ttsMcp,
  barcodeMcp,
  ...(process.platform === 'darwin' ? [appleMcp, macosMcp] : [])
]
