import os from 'node:os'
import path from 'node:path'

/** 所有本地状态（配置、日志、命令历史、回收站、下载的 cloudflared）都落在这里。 */
export function centerHome(): string {
  return process.env.MCP_CENTER_HOME?.trim() || path.join(os.homedir(), '.mcp-center')
}

export function configPath(): string {
  return process.env.MCP_CENTER_CONFIG?.trim() || path.join(centerHome(), 'config.json')
}
