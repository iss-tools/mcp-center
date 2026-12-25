import type { ServerEntry } from './registry.js'

/**
 * 网关对外的一个工具。
 *
 * `qualified` 是客户端看到的唯一名字：`<serverId>__<tool>`。上游原始名保留在
 * `tool` 里，路由时按注册表精确回填，不靠字符串猜测。
 */
export interface CatalogTool {
  serverId: string
  serverName: string
  tool: string
  qualified: string
  description: string
  /** 上游声明的 JSON Schema 原样透传，网关不改写。 */
  inputSchema: Record<string, unknown>
  /** 上游声明的返回值 JSON Schema（MCP 2025-06-18），原样透传。 */
  outputSchema?: Record<string, unknown>
  /** 上游声明的只读/破坏性提示，原样透传。 */
  annotations?: Record<string, unknown>
  tags?: string[]
}

/** 控制台用的目录视图：附带注册项，避免前端二次拼装。 */
export interface CatalogView {
  server: ServerEntry
  tools: CatalogTool[]
}

/**
 * MCP 除了工具之外还声明两类能力：资源（`resources/list`）与提示词
 * （`prompts/list`）。中心不转发它们，只在详情里展示「这个 MCP 还有什么」，
 * 免得为了看一眼资源清单去翻上游自己的文档。
 */
export interface UpstreamResource {
  uri: string
  name: string
  title?: string
  description?: string
  mimeType?: string
}

export interface UpstreamPromptArgument {
  name: string
  description?: string
  required?: boolean
}

export interface UpstreamPrompt {
  name: string
  title?: string
  description?: string
  arguments?: UpstreamPromptArgument[]
}

/**
 * 高危工具名模式：能改文件、能跑命令、能提交代码的都算。
 *
 * 只看上游原始工具名（`tool`），不看 `serverId`——任意上游的同名工具都该被点名。
 * 这是启发式，不是策略：它只用来在公网入口打开时把风险摆到用户面前。
 */
const HIGH_RISK_TOOL_PATTERN =
  /(?:^|_)(?:sh_run|exec|execute|shell|spawn|write|append|edit|delete|remove|unlink|move|copy|mkdir|git_add|restore|reset|checkout|merge|stash|commit|fetch|pull|push|upload|patch|kill|chmod|chown|sudo|truncate)(?:_|$)/i

export function isHighRiskTool(tool: Pick<CatalogTool, 'tool'>): boolean {
  return HIGH_RISK_TOOL_PATTERN.test(tool.tool)
}

/** 对外暴露的高危工具，按工具名排序，供公网入口告警使用。 */
export function highRiskTools(tools: CatalogTool[]): string[] {
  return tools
    .filter(isHighRiskTool)
    .map((tool) => tool.qualified)
    .sort()
}
