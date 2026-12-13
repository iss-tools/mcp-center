import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** `~` / `~/x` 展开成家目录；其余原样返回。 */
export function expandHome(input: string): string {
  if (input === '~') return os.homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) return path.join(os.homedir(), input.slice(2))
  return input
}

/** 把用户输入解析成绝对路径：`~` 展开、相对路径按 cwd 解析、结果规范化。 */
export function resolveUserPath(input: string, cwd: string): string {
  const expanded = expandHome(input.trim())
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(cwd, expanded)
}

/**
 * 解析出最深的已存在祖先，再把还不存在的尾段接回去。
 *
 * 直接对未创建的多层路径做 lexical 判断会被符号链接骗过去（`link/new/../../..`）。
 * 悬空符号链接与意外的文件系统错误一律 fail closed，由调用方转成「拒绝」。
 */
export function resolveRealPath(input: string, cwd = process.cwd()): string {
  let current = resolveUserPath(input, cwd)
  const missing: string[] = []

  while (true) {
    try {
      const resolved = (fs.realpathSync.native ?? fs.realpathSync)(current)
      return path.join(resolved, ...missing.reverse())
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error

      try {
        const stat = fs.lstatSync(current)
        if (stat.isSymbolicLink()) {
          throw new Error(`无法安全解析悬空符号链接：${current}`, { cause: error })
        }
      } catch (lstatError) {
        const lstatCode = (lstatError as NodeJS.ErrnoException).code
        if (lstatCode !== 'ENOENT' && lstatCode !== 'ENOTDIR') throw lstatError
      }

      const parent = path.dirname(current)
      if (parent === current) throw error
      missing.push(path.basename(current))
      current = parent
    }
  }
}
