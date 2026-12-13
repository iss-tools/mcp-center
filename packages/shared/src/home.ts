import os from 'node:os'
import path from 'node:path'

/**
 * 所有本地状态（配置、日志、回收站、下载的 cloudflared）都落在这里。
 * 旧版本用的是 `~/.mcp-bridge`，改名后保留只读兼容，由 core/config 负责迁移。
 */
export function centerHome(): string {
  return process.env.MCP_CENTER_HOME?.trim() || path.join(os.homedir(), '.mcp-center')
}

export function configPath(): string {
  return process.env.MCP_CENTER_CONFIG?.trim() || path.join(centerHome(), 'config.json')
}

export function legacyHome(): string {
  return process.env.MCP_CENTER_LEGACY_HOME?.trim() || path.join(os.homedir(), '.mcp-bridge')
}

export function legacyConfigPath(): string {
  return path.join(legacyHome(), 'config.json')
}
