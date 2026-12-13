import { TOOL_SEPARATOR } from './registry.js'

/** 网关对外暴露的工具名：`<serverId>__<tool>`。 */
export function qualifyTool(serverId: string, tool: string): string {
  return `${serverId}${TOOL_SEPARATOR}${tool}`
}

/**
 * 拆分工具名。只看第一个分隔符：上游工具名里允许出现 `__`，
 * 按最后一次拆分反而会认错上游。
 */
export function splitQualifiedTool(qualified: string): { serverId: string; tool: string } | null {
  const index = qualified.indexOf(TOOL_SEPARATOR)
  if (index <= 0) return null
  const serverId = qualified.slice(0, index)
  const tool = qualified.slice(index + TOOL_SEPARATOR.length)
  if (!serverId || !tool) return null
  return { serverId, tool }
}

/** 工具过滤规则：`*` 与 `?` 通配，大小写敏感（MCP 工具名本身区分大小写），线性时间无正则回溯。 */
export function matchesToolPattern(pattern: string, tool: string): boolean {
  if (pattern === '*') return true
  if (!pattern.includes('*') && !pattern.includes('?')) return pattern === tool

  let p = 0
  let t = 0
  let starIndex = -1
  let matchIndex = 0

  while (t < tool.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === tool[t])) {
      p += 1
      t += 1
    } else if (p < pattern.length && pattern[p] === '*') {
      starIndex = p
      matchIndex = t
      p += 1
    } else if (starIndex !== -1) {
      p = starIndex + 1
      matchIndex += 1
      t = matchIndex
    } else {
      return false
    }
  }

  while (p < pattern.length && pattern[p] === '*') {
    p += 1
  }

  return p === pattern.length
}
