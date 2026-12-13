import path from 'node:path'

/** 路径是否位于 root 之内（包含 root 本身），同前缀的兄弟目录不算。 */
export function isInside(root: string, target: string): boolean {
  const normalizedRoot = path.normalize(root)
  const normalizedTarget = path.normalize(target)
  const caseInsensitive = process.platform === 'darwin' || process.platform === 'win32'
  const relative = path.relative(
    caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot,
    caseInsensitive ? normalizedTarget.toLowerCase() : normalizedTarget
  )
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}
