/**
 * 工作区目录的唯一解析入口。
 *
 * 只读 pnpm-workspace.yaml 的 packages 列表，按 `*` / `**` 展开目录，命中 package.json 的才算工作区包。
 * 新增目录自动生效、删除目录自动失效，不需要再改 commitlint 或发布校验脚本。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

const DEFAULT_PATTERNS = ['apps/*', 'packages/*', 'mcps/*', 'plugins/*']

/** 解析 pnpm-workspace.yaml 的 packages 列表；文件缺失时回退到约定目录。 */
export function workspacePatterns() {
  const file = join(root, 'pnpm-workspace.yaml')
  if (!existsSync(file)) return DEFAULT_PATTERNS

  const patterns = []
  let inPackages = false
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trimEnd()
    if (/^packages\s*:/.test(line)) {
      inPackages = true
      continue
    }
    if (inPackages && /^\S/.test(line)) break // 已进入下一个顶层键
    const item = /^\s*-\s*['"]?([^'"]+?)['"]?\s*$/.exec(line)
    if (inPackages && item) patterns.push(item[1])
  }
  return patterns.length > 0 ? patterns : DEFAULT_PATTERNS
}

function segmentMatcher(segment) {
  return new RegExp(`^${segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`)
}

function expand(base, segments) {
  if (segments.length === 0) return existsSync(join(base, 'package.json')) ? [base] : []
  if (!existsSync(base)) return []

  const [segment, ...rest] = segments
  const out = []

  if (segment === '**') {
    out.push(...expand(base, rest)) // 零层
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      out.push(...expand(join(base, entry.name), segments)) // 再吃掉一层
    }
    return out
  }

  if (segment.includes('*')) {
    const matcher = segmentMatcher(segment)
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules') continue
      if (matcher.test(entry.name)) out.push(...expand(join(base, entry.name), rest))
    }
    return out
  }

  const next = join(base, segment)
  return existsSync(next) ? expand(next, rest) : []
}

/** 命中 package.json 的工作区目录（绝对路径，去重后排序）。 */
export function workspaceDirs() {
  const dirs = new Set()
  for (const pattern of workspacePatterns()) {
    for (const dir of expand(root, pattern.replace(/^\.\//, '').split('/'))) dirs.add(dir)
  }
  return [...dirs].sort()
}

/**
 * 工作区包对应的 commit scope：默认取目录名。
 * 目录名重复时（如 packages/foo 与 plugins/foo）回退到包名，避免歧义。
 */
export function workspaceScopes() {
  const byDirName = new Map()
  for (const dir of workspaceDirs()) {
    const dirName = dir.split(/[\\/]/).pop()
    const list = byDirName.get(dirName) ?? []
    list.push(dir)
    byDirName.set(dirName, list)
  }

  const scopes = new Set()
  for (const [dirName, dirs] of byDirName) {
    if (dirs.length === 1) {
      scopes.add(dirName)
      continue
    }
    for (const dir of dirs) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
        scopes.add(pkg.name ?? dirName)
      } catch {
        scopes.add(dirName)
      }
    }
  }
  return [...scopes].sort()
}
