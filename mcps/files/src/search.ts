import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { MAX_FILE_BYTES, relativeToWorkspace, resolvePath } from './helpers.js'
import type { FsContext, FsFindMatch, FsFindResult, FsSearchMatch, FsSearchResult, FsTreeResult } from './types.js'

const DEFAULT_IGNORED_DIRS = new Set(['.git', 'node_modules', 'dist'])
const MAX_WALK_FILES = 10_000

/**
 * 将简易 glob 模式转为正则：支持 `*`（单层）、`**`（跨层）与 `?`（单字符）。
 * 模式中不包含 `/` 时，默认同时匹配相对路径或文件名本身。
 */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').trim()
  let regexStr = '^'
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?'
          i += 2
        } else {
          regexStr += '.*'
          i += 1
        }
      } else {
        regexStr += '[^/]*'
      }
    } else if (ch === '?') {
      regexStr += '[^/]'
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      regexStr += `\\${ch}`
    } else {
      regexStr += ch
    }
  }
  regexStr += '$'
  return new RegExp(regexStr, 'i')
}

function matchesGlob(relPosix: string, name: string, pattern?: string, compiled?: RegExp): boolean {
  if (!pattern || !compiled) return true
  const hasSlash = pattern.includes('/') || pattern.includes('\\')
  return hasSlash ? compiled.test(relPosix) : compiled.test(name) || compiled.test(relPosix)
}

export async function fsFind(
  args: {
    path?: string
    pattern?: string
    type?: 'file' | 'dir' | 'any'
    maxDepth?: number
    limit?: number
    includeHidden?: boolean
  },
  ctx: FsContext
): Promise<FsFindResult> {
  const root = resolvePath(args.path ?? '.', ctx.workspace)
  const rootStat = await fs.stat(root)
  if (!rootStat.isDirectory()) throw new Error(`不是目录：${root}`)

  const maxDepth = Math.max(1, Math.min(30, Number(args.maxDepth ?? 10)))
  const limit = Math.max(1, Math.min(2000, Number(args.limit ?? 200)))
  const typeFilter = args.type ?? 'any'
  const includeHidden = args.includeHidden === true
  const compiled = args.pattern?.trim() ? globToRegExp(args.pattern) : undefined

  const matches: FsFindMatch[] = []
  let truncated = false
  let visited = 0

  async function walk(currentDir: string, depth: number): Promise<void> {
    if (depth > maxDepth || truncated) return
    let entries: Dirent[]
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (truncated) return
      const name = entry.name
      if (!includeHidden && name.startsWith('.')) continue
      if (entry.isDirectory() && DEFAULT_IGNORED_DIRS.has(name)) continue

      visited += 1
      if (visited > MAX_WALK_FILES) {
        truncated = true
        return
      }

      const full = path.join(currentDir, name)
      const relPosix = path.relative(root, full).split(path.sep).join('/')
      const entryType: 'file' | 'dir' | 'link' = entry.isDirectory() ? 'dir' : entry.isSymbolicLink() ? 'link' : 'file'

      const typeOk =
        typeFilter === 'any' ||
        (typeFilter === 'dir' && entryType === 'dir') ||
        (typeFilter === 'file' && entryType === 'file')

      if (typeOk && matchesGlob(relPosix, name, args.pattern, compiled)) {
        let size = 0
        try {
          size = (await fs.lstat(full)).size
        } catch {
          // ignore
        }
        matches.push({ path: relPosix, type: entryType, size })
        if (matches.length >= limit) {
          truncated = true
          return
        }
      }

      if (entryType === 'dir' && depth < maxDepth) {
        await walk(full, depth + 1)
      }
    }
  }

  await walk(root, 1)

  return {
    path: root,
    relative: relativeToWorkspace(ctx.workspace, root),
    count: matches.length,
    truncated,
    matches
  }
}

function buildSearchMatcher(query: string, useRegex: boolean, caseSensitive: boolean): RegExp {
  if (!query) throw new Error('query 不能为空')
  const flags = caseSensitive ? 'g' : 'gi'
  if (useRegex) {
    try {
      return new RegExp(query, flags)
    } catch (error) {
      throw new Error(`正则表达式无效：${error instanceof Error ? error.message : String(error)}`, { cause: error })
    }
  }
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(escaped, flags)
}

async function searchSingleFile(
  filePath: string,
  displayFile: string,
  matcher: RegExp,
  contextLines: number,
  remaining: number
): Promise<{ matches: FsSearchMatch[]; hitLimit: boolean }> {
  let stat: Awaited<ReturnType<typeof fs.stat>>
  try {
    stat = await fs.stat(filePath)
  } catch {
    return { matches: [], hitLimit: false }
  }
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return { matches: [], hitLimit: false }

  let buffer: Buffer
  try {
    buffer = await fs.readFile(filePath)
  } catch {
    return { matches: [], hitLimit: false }
  }
  if (buffer.includes(0)) return { matches: [], hitLimit: false }

  const lines = buffer.toString('utf8').split(/\r?\n/)
  const matches: FsSearchMatch[] = []
  let hitLimit = false

  for (let i = 0; i < lines.length; i += 1) {
    matcher.lastIndex = 0
    const found = matcher.exec(lines[i])
    if (!found) continue

    const item: FsSearchMatch = {
      file: displayFile,
      line: i + 1,
      column: found.index + 1,
      text: lines[i]
    }
    if (contextLines > 0) {
      const start = Math.max(0, i - contextLines)
      const end = Math.min(lines.length, i + 1 + contextLines)
      if (start < i) item.before = lines.slice(start, i)
      if (i + 1 < end) item.after = lines.slice(i + 1, end)
    }
    matches.push(item)
    if (matches.length >= remaining) {
      hitLimit = true
      break
    }
  }

  return { matches, hitLimit }
}

export async function fsSearch(
  args: {
    query: string
    path?: string
    regex?: boolean
    caseSensitive?: boolean
    include?: string
    maxResults?: number
    contextLines?: number
  },
  ctx: FsContext
): Promise<FsSearchResult> {
  const root = resolvePath(args.path ?? '.', ctx.workspace)
  const stat = await fs.stat(root)
  const matcher = buildSearchMatcher(String(args.query ?? ''), args.regex === true, args.caseSensitive === true)
  const maxResults = Math.max(1, Math.min(1000, Number(args.maxResults ?? 100)))
  const contextLines = Math.max(0, Math.min(5, Number(args.contextLines ?? 0)))
  const includeCompiled = args.include?.trim() ? globToRegExp(args.include) : undefined

  const matches: FsSearchMatch[] = []
  let truncated = false

  if (stat.isFile()) {
    const res = await searchSingleFile(root, path.basename(root), matcher, contextLines, maxResults)
    matches.push(...res.matches)
    truncated = res.hitLimit
    return {
      path: root,
      relative: relativeToWorkspace(ctx.workspace, root),
      query: args.query,
      count: matches.length,
      truncated,
      matches
    }
  }

  if (!stat.isDirectory()) throw new Error(`既不是文件也不是目录：${root}`)

  let visited = 0

  async function walk(currentDir: string): Promise<void> {
    if (truncated) return
    let entries: Dirent[]
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))

    for (const entry of entries) {
      if (truncated) return
      const name = entry.name
      if (name.startsWith('.')) continue
      if (entry.isDirectory() && DEFAULT_IGNORED_DIRS.has(name)) continue
      if (entry.isSymbolicLink()) continue

      visited += 1
      if (visited > MAX_WALK_FILES) {
        truncated = true
        return
      }

      const full = path.join(currentDir, name)
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      if (!entry.isFile()) continue

      const relPosix = path.relative(root, full).split(path.sep).join('/')
      if (!matchesGlob(relPosix, name, args.include, includeCompiled)) continue

      const remaining = maxResults - matches.length
      if (remaining <= 0) {
        truncated = true
        return
      }
      const res = await searchSingleFile(full, relPosix, matcher, contextLines, remaining)
      matches.push(...res.matches)
      if (res.hitLimit || matches.length >= maxResults) {
        truncated = true
        return
      }
    }
  }

  await walk(root)

  return {
    path: root,
    relative: relativeToWorkspace(ctx.workspace, root),
    query: args.query,
    count: matches.length,
    truncated,
    matches
  }
}

export async function fsTree(
  args: { path?: string; maxDepth?: number; limit?: number; includeHidden?: boolean },
  ctx: FsContext
): Promise<FsTreeResult> {
  const root = resolvePath(args.path ?? '.', ctx.workspace)
  const stat = await fs.stat(root)
  if (!stat.isDirectory()) throw new Error(`不是目录：${root}`)

  const maxDepth = Math.max(1, Math.min(10, Number(args.maxDepth ?? 3)))
  const limit = Math.max(1, Math.min(2000, Number(args.limit ?? 300)))
  const includeHidden = args.includeHidden === true
  const lines: string[] = [relativeToWorkspace(ctx.workspace, root)]
  let count = 0
  let truncated = false

  async function walk(currentDir: string, prefix: string, depth: number): Promise<void> {
    if (depth > maxDepth || truncated) return
    let raw: Dirent[]
    try {
      raw = await fs.readdir(currentDir, { withFileTypes: true })
    } catch {
      return
    }
    const entries = raw
      .filter((entry) => {
        if (!includeHidden && entry.name.startsWith('.')) return false
        if (entry.isDirectory() && DEFAULT_IGNORED_DIRS.has(entry.name)) return false
        return true
      })
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))

    for (let i = 0; i < entries.length; i += 1) {
      if (truncated) return
      if (count >= limit) {
        truncated = true
        return
      }
      const entry = entries[i]
      const isLast = i === entries.length - 1
      const branch = isLast ? '└── ' : '├── '
      const suffix = entry.isDirectory() ? '/' : entry.isSymbolicLink() ? '@' : ''
      lines.push(`${prefix}${branch}${entry.name}${suffix}`)
      count += 1

      if (entry.isDirectory() && depth < maxDepth) {
        await walk(path.join(currentDir, entry.name), `${prefix}${isLast ? '    ' : '│   '}`, depth + 1)
      }
    }
  }

  await walk(root, '', 1)
  if (truncated) lines.push('… (已达条数上限)')

  return {
    path: root,
    relative: relativeToWorkspace(ctx.workspace, root),
    count,
    truncated,
    tree: lines.join('\n')
  }
}
