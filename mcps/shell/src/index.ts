import type { McpPackage } from '@iss-ai/mcp-center-mcp-kit'
import { registerShellTools } from './shell.js'

/** 命令工具集：前台执行 + 后台任务（任务表由中心持有，跨包共享）。 */
export const shellMcp: McpPackage = {
  id: 'shell',
  name: '命令工具集',
  description: '前台执行与后台任务，超时与输出裁剪由中心统一控制',
  guardFields: ['operation', 'command', 'path'],
  register: registerShellTools
}
