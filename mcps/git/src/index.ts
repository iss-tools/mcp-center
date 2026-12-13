import type { McpPackage } from '@iss-ai/mcp-center-mcp-kit'
import { registerGitTools } from './git.js'

/** Git 工具集：只读用 `read` 判定，commit 这类写操作用 `execute` 判定。 */
export const gitMcp: McpPackage = {
  id: 'git',
  name: 'Git 工具集',
  description: '状态、差异、日志、分支与提交，命令同样经过策略判定',
  guardFields: ['operation', 'command', 'path'],
  register: registerGitTools
}
