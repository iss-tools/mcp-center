import { adaptToolMap, defineMcpPackage, defineTool, type McpPackage } from '@iss-ai/mcp-center-mcp-kit'
import type { CenterPlugin } from '@iss-ai/mcp-center-plugin-sdk'

/** 类型辅助函数：编写自定义策略或审计插件。 */
export function definePlugin(plugin: CenterPlugin): CenterPlugin {
  return plugin
}

/** 类型辅助函数：编写自定义内置 MCP 工具集包。 */
export function defineMcp(pkg: McpPackage): McpPackage {
  return pkg
}

export { adaptToolMap, defineMcpPackage, defineTool }
