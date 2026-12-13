import { createToolRegistrar } from './registrar.js'
import type { McpDeps, McpPackage, McpProvider } from './types.js'

/**
 * 把若干工具集包合并成一个 provider。
 *
 * 顺序即控制台里的工具展示顺序；同名工具不在这里去重，冲突交给中心发现层
 * （同一个上游内重名会让 MCP 客户端的行为不确定，属于配置错误）。
 */
export function createMcpProvider(packages: McpPackage[], deps: McpDeps): McpProvider {
  const registrar = createToolRegistrar(deps)
  for (const pkg of packages) pkg.register(registrar, deps)

  return {
    tools: registrar.tools(),
    dispose() {
      // 后台任务由中心统一回收，当前没有需要释放的句柄；保留钩子给未来的长连接工具。
    }
  }
}
