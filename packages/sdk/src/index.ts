// Full-capability extension facade (embedded runtime + custom MCPs + plugins + stores)
export {
  McpCenterBuilder,
  createMcpCenter,
  type LocalToolCallInput,
  type McpCenterFacadeOptions,
  type McpCenterHandle
} from './center.js'
export { adaptToolMap, defineMcp, defineMcpPackage, definePlugin, defineTool } from './extensions.js'
export {
  createMemoryAuditStore,
  createMemoryCommandStore,
  createMemoryConfigStore,
  defineAuditStore,
  defineCommandStore,
  defineConfigStore,
  type MemoryConfigStore
} from './stores.js'

// Re-export core extension building blocks & contracts
export {
  builtinMcps,
  filesMcp,
  gitMcp,
  shellMcp,
  startMcpCenter,
  type McpCenterInstance,
  type McpCenterOptions
} from '@iss-ai/mcp-center'
export {
  AuditLogger,
  CenterRuntime,
  CommandHistoryStore,
  createFileConfigStore,
  type AuditStore,
  type CommandStore,
  type ConfigContext,
  type ConfigStore,
  type CreateApiKeyInput,
  type LogInput,
  type RuntimeEvent,
  type UpdateApiKeyInput
} from '@iss-ai/mcp-center-core'
export type {
  AdaptToolMapOptions,
  CallToolResult,
  McpDeps,
  McpPackage,
  McpPackageDefinition,
  McpToolDefinition,
  ToolMapEntry
} from '@iss-ai/mcp-center-mcp-kit'
export { policyGuardPlugin } from '@iss-ai/mcp-center-plugin-policy-guard'
export {
  PluginHost,
  type CallContext,
  type CenterPlugin,
  type GuardContext,
  type GuardResult
} from '@iss-ai/mcp-center-plugin-sdk'

// Remote HTTP/WS client exports
export * from './client.js'
