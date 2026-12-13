import type { McpPackage } from '@iss-ai/mcp-center-mcp-kit'
import { registerFsTools } from './fs.js'

/**
 * 文件工具集：读、写、编辑、删、列目录。
 *
 * 所有写操作都先过策略判定，删文件走系统回收站而不是直接 unlink。
 */
export const filesMcp: McpPackage = {
  id: 'files',
  name: '文件工具集',
  description: '读、写、编辑、删除与列目录，写操作受策略插件约束',
  // 文件工具集不上报命令行：它的操作只有读、写、删与路径。
  guardFields: ['operation', 'path'],
  register: registerFsTools
}

export { applyEdit } from './edit.js'
