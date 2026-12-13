import { z } from 'zod'
import { fsDelete, fsEdit, fsList, fsRead, fsWrite } from './actions.js'

export const fsListSchema = {
  name: 'fs_list',
  description: '列出目录内容（目录优先，含大小与修改时间）',
  operation: 'read',
  shape: {
    path: z.string().optional().describe('目录路径，默认工作区根目录'),
    limit: z.number().int().min(1).max(2000).optional()
  }
} as const

export const fsReadSchema = {
  name: 'fs_read',
  description: '读取文本文件内容，可按行偏移与数量分页',
  operation: 'read',
  shape: {
    path: z.string().describe('文件路径'),
    offset: z.number().int().min(1).optional().describe('起始行，默认 1'),
    limit: z.number().int().min(1).max(4000).optional().describe('读取行数，默认 400'),
    numbered: z.boolean().optional().describe('是否输出行号')
  }
} as const

export const fsWriteSchema = {
  name: 'fs_write',
  description: '创建或覆盖文本文件（自动创建父目录），写入前会经过路径策略校验',
  operation: 'write',
  shape: {
    path: z.string().describe('文件路径'),
    content: z.string().describe('完整文件内容'),
    createDirs: z.boolean().optional().describe('是否自动创建父目录，默认 true')
  }
} as const

export const fsEditSchema = {
  name: 'fs_edit',
  description: '对文件做精确文本替换，默认要求匹配唯一',
  operation: 'write',
  shape: {
    path: z.string().describe('文件路径'),
    oldText: z.string().describe('要替换的原文本'),
    newText: z.string().describe('替换后的文本'),
    replaceAll: z.boolean().optional().describe('匹配多处时是否全部替换')
  }
} as const

export const fsDeleteSchema = {
  name: 'fs_delete',
  description: '删除文件或目录，默认移入本地回收站而不是永久删除',
  operation: 'delete',
  shape: {
    path: z.string().describe('目标路径'),
    recursive: z.boolean().optional().describe('目录是否递归删除，默认 false'),
    permanent: z.boolean().optional().describe('是否永久删除，默认 false（移入回收站）')
  }
} as const

export const fsToolsSchema = [fsListSchema, fsReadSchema, fsWriteSchema, fsEditSchema, fsDeleteSchema] as const

export const fsToolMap = {
  fs_list: { schema: fsListSchema, handler: fsList },
  fs_read: { schema: fsReadSchema, handler: fsRead },
  fs_write: { schema: fsWriteSchema, handler: fsWrite },
  fs_edit: { schema: fsEditSchema, handler: fsEdit },
  fs_delete: { schema: fsDeleteSchema, handler: fsDelete }
} as const

export const toolsSchema = fsToolsSchema
export const toolMap = fsToolMap
