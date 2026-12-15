/**
 * 对外展示的版本号优先读取当前包自身 package.json（所有公开包采用锁步版本号），
 * 在单仓源码环境下也兼容向上查找根 package.json。
 */
import fs from 'node:fs'
import path from 'node:path'

declare const __MCP_CENTER_VERSION__: string | undefined

function readVersion(): string {
  if (typeof __MCP_CENTER_VERSION__ === 'string' && __MCP_CENTER_VERSION__.trim()) {
    return __MCP_CENTER_VERSION__.trim()
  }
  if (typeof path?.join !== 'function' || typeof fs?.readFileSync !== 'function') {
    return '0.0.0'
  }
  let dir = import.meta.dirname
  if (!dir) return '0.0.0'

  const ownPkgFile = path.resolve(dir, '../package.json')
  try {
    const parsed = JSON.parse(fs.readFileSync(ownPkgFile, 'utf8')) as { name?: string; version?: string }
    if (parsed.name === '@iss-ai/mcp-center-shared' && typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim()
    }
  } catch {
    // 回退到向上查找
  }

  for (let depth = 0; depth < 5; depth += 1) {
    const file = path.join(dir, 'package.json')
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { name?: string; version?: string }
      if (
        (parsed.name === '@iss-ai/mcp-center' ||
          parsed.name === '@iss-ai/mcp-center-monorepo' ||
          parsed.name === 'mcp-center') &&
        typeof parsed.version === 'string' &&
        parsed.version.trim()
      ) {
        return parsed.version.trim()
      }
    } catch {
      // 继续向上找
    }
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return '0.0.0'
}

export const VERSION = /* @__PURE__ */ readVersion()
