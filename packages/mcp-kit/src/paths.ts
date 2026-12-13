import { resolveRealPath, resolveUserPath } from '@iss-ai/mcp-center-plugin-sdk'

/** 解析用户输入路径：`~` 展开、相对路径按 cwd 解析；实现与策略插件共用一份。 */
export function resolvePath(input: string, cwd: string): string {
  if (!input || !input.trim()) return cwd
  return resolveUserPath(input, cwd)
}

/**
 * 解析出最深的已存在祖先再接回缺失尾段，避免符号链接把授权范围骗过去。
 * 与 policy-guard 用的是同一份实现，避免两处判定漂移。
 */
export function realPathFor(input: string, cwd: string): string {
  return resolveRealPath(input, cwd)
}
