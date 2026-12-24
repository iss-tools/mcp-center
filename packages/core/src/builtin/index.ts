import {
  createMcpProvider,
  defineMcpPackage,
  type GuardField,
  type McpDeps,
  type McpPackage,
  type McpProvider
} from '@iss-ai/mcp-center-mcp-kit'
import type { BuiltinSourceDescriptor } from '../registry/normalize.js'
import { metaTools } from './meta.js'

/**
 * 中心的诊断工具（探活、查看中心状态、只看策略结论）。
 *
 * 它描述的是中心自己，不属于任何扩展包，所以留在 core 里，但和 files / git /
 * shell 一样是一个独立的源——可以单独出口，也可以从注册表里删掉。
 */
export const centerMcpPackage: McpPackage = defineMcpPackage({
  id: 'center',
  name: '中心诊断',
  description: '探活、查看中心状态与策略结论',
  tools: metaTools
})

/** 装配用的源描述：配置默认值与控制台的源列表都读它。 */
export function builtinDescriptors(mcps: McpPackage[]): BuiltinSourceDescriptor[] {
  return [centerMcpPackage, ...mcps].map((pkg) => ({
    id: pkg.id,
    name: pkg.name,
    description: pkg.description
  }))
}

/**
 * 每个内置源在判定上下文里能补哪些字段。
 *
 * 控制台按它裁剪策略规则表单：`files` 组里不该出现「命令正则」，因为文件
 * 工具集从不往判定上下文里放命令行。中心诊断工具自己不经过操作级授权，
 * 所以只有工具名。
 */
export function builtinGuardFields(mcps: McpPackage[]): Record<string, GuardField[]> {
  return Object.fromEntries([centerMcpPackage, ...mcps].map((pkg) => [pkg.id, pkg.guardFields ?? []]))
}

/** 一个内置源：注册项 id 与它自己的 provider。 */
export interface BuiltinSource {
  id: string
  provider: McpProvider
  dispose(): void
}

/**
 * 把应用层注入的 mcp 包加上中心自带的诊断包，各自建成独立的源。
 *
 * 每个源有自己的 `serverId`，所以审计日志、工具名前缀、出口里的引用都能区分
 * 是 files 还是 git；它们共用一份 `jobs` 与判定上下文，避免后台任务失联。
 */
export function createBuiltinSources(
  mcps: McpPackage[],
  deps: McpDeps | ((serverId: string) => McpDeps)
): BuiltinSource[] {
  return [centerMcpPackage, ...mcps].map((pkg) => {
    const resolvedDeps = typeof deps === 'function' ? deps(pkg.id) : { ...deps, serverId: pkg.id }
    const provider = createMcpProvider([pkg], { ...resolvedDeps, serverId: pkg.id })
    return { id: pkg.id, provider, dispose: () => provider.dispose() }
  })
}
