/**
 * 对外展示的版本号只有一个来源：仓库根 package.json。
 *
 * 从 `src/` 与 `dist/` 出发的层级不同，所以逐级向上找 `name === 'mcp-center'`
 * 的包，而不是写死 `../../package.json`。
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
  for (let depth = 0; depth < 5; depth += 1) {
    const file = path.join(dir, 'package.json')
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { name?: string; version?: string }
      if (
        (parsed.name === '@iss-ai/mcp-center' || parsed.name === 'mcp-center') &&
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
