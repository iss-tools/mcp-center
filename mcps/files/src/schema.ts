import { z } from 'zod'
import { fsAppend, fsCopy, fsDelete, fsEdit, fsList, fsMkdir, fsMove, fsRead, fsStat, fsWrite } from './actions.js'
import { fsFind, fsSearch, fsTree } from './search.js'

const fsEntryOutputSchema = z.object({
  name: z.string(),
  type: z.enum(['dir', 'link', 'file']),
  size: z.number(),
  modified: z.string()
})

export const fsListSchema = {
  name: 'fs_list',
  description: '列出目录内容（目录优先，含大小与修改时间）',
  operation: 'read',
  shape: {
    path: z.string().optional().describe('目录路径，默认工作区根目录'),
    limit: z.number().int().min(1).max(2000).optional()
  },
  outputShape: {
    path: z.string(),
    relative: z.string(),
    count: z.number().int(),
    entries: z.array(fsEntryOutputSchema)
  }
} as const

export const fsTreeSchema = {
  name: 'fs_tree',
  description: '以树形结构列出目录层级（自动忽略 .git / node_modules / dist）',
  operation: 'read',
  shape: {
    path: z.string().optional().describe('起始目录，默认工作区根目录'),
    maxDepth: z.number().int().min(1).max(10).optional().describe('最大深度，默认 3'),
    limit: z.number().int().min(1).max(2000).optional().describe('最大节点数，默认 300'),
    includeHidden: z.boolean().optional().describe('是否包含以 . 开头的隐藏项，默认 false')
  },
  outputShape: {
    path: z.string(),
    relative: z.string(),
    count: z.number().int(),
    truncated: z.boolean(),
    tree: z.string()
  }
} as const

export const fsStatSchema = {
  name: 'fs_stat',
  description: '查看路径是否存在及类型、大小、修改时间与符号链接目标',
  operation: 'read',
  shape: {
    path: z.string().describe('文件或目录路径')
  },
  outputShape: {
    path: z.string(),
    relative: z.string(),
    exists: z.boolean(),
    type: z.enum(['file', 'dir', 'link', 'other']).optional(),
    size: z.number().optional(),
    modified: z.string().optional(),
    created: z.string().optional(),
    isSymlink: z.boolean().optional(),
    realPath: z.string().optional()
  }
} as const

export const fsFindSchema = {
  name: 'fs_find',
  description: '按文件名或 glob 模式递归查找文件与目录（自动忽略 .git / node_modules / dist）',
  operation: 'read',
  shape: {
    path: z.string().optional().describe('起始目录，默认工作区根目录'),
    pattern: z.string().optional().describe('文件名或 glob 模式，例如 *.ts 或 **/*.test.ts'),
    type: z.enum(['file', 'dir', 'any']).optional().describe('过滤类型，默认 any'),
    maxDepth: z.number().int().min(1).max(30).optional().describe('最大递归深度，默认 10'),
    limit: z.number().int().min(1).max(2000).optional().describe('最大返回条数，默认 200'),
    includeHidden: z.boolean().optional().describe('是否包含以 . 开头的隐藏项，默认 false')
  },
  outputShape: {
    path: z.string(),
    relative: z.string(),
    count: z.number().int(),
    truncated: z.boolean(),
    matches: z.array(
      z.object({
        path: z.string(),
        type: z.enum(['file', 'dir', 'link']),
        size: z.number()
      })
    )
  }
} as const

export const fsSearchSchema = {
  name: 'fs_search',
  description: '在目录或文件中搜索文本或正则（自动忽略二进制与 .git / node_modules / dist）',
  operation: 'read',
  shape: {
    query: z.string().min(1).describe('要搜索的文本或正则表达式'),
    path: z.string().optional().describe('搜索目录或文件路径，默认工作区根目录'),
    regex: z.boolean().optional().describe('是否按正则表达式匹配，默认 false'),
    caseSensitive: z.boolean().optional().describe('是否区分大小写，默认 false'),
    include: z.string().optional().describe('仅搜索匹配该 glob 的文件，例如 *.ts'),
    maxResults: z.number().int().min(1).max(1000).optional().describe('最大返回命中条数，默认 100'),
    contextLines: z.number().int().min(0).max(5).optional().describe('每条命中附带的上下文行数，默认 0')
  },
  outputShape: {
    path: z.string(),
    relative: z.string(),
    query: z.string(),
    count: z.number().int(),
    truncated: z.boolean(),
    matches: z.array(
      z.object({
        file: z.string(),
        line: z.number().int(),
        column: z.number().int(),
        text: z.string(),
        before: z.array(z.string()).optional(),
        after: z.array(z.string()).optional()
      })
    )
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

export const fsAppendSchema = {
  name: 'fs_append',
  description: '向文本文件末尾追加内容（文件不存在时自动创建）',
  operation: 'write',
  shape: {
    path: z.string().describe('文件路径'),
    content: z.string().describe('要追加的文本内容'),
    createDirs: z.boolean().optional().describe('是否自动创建父目录，默认 true'),
    newline: z.boolean().optional().describe('若原文件非空且末尾无换行，是否自动先补换行符，默认 false')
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

export const fsMkdirSchema = {
  name: 'fs_mkdir',
  description: '创建目录（默认递归创建父目录）',
  operation: 'write',
  shape: {
    path: z.string().describe('目录路径'),
    recursive: z.boolean().optional().describe('是否递归创建父目录，默认 true')
  }
} as const

export const fsMoveSchema = {
  name: 'fs_move',
  description: '移动或重命名文件或目录（支持跨文件系统移动）',
  operation: 'write',
  shape: {
    from: z.string().describe('源路径'),
    to: z.string().describe('目标路径'),
    overwrite: z.boolean().optional().describe('目标已存在时是否覆盖，默认 false')
  }
} as const

export const fsCopySchema = {
  name: 'fs_copy',
  description: '复制文件或目录',
  operation: 'write',
  shape: {
    from: z.string().describe('源路径'),
    to: z.string().describe('目标路径'),
    recursive: z.boolean().optional().describe('目录是否递归复制，默认 true'),
    overwrite: z.boolean().optional().describe('目标已存在时是否覆盖，默认 false')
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

export const fsToolsSchema = [
  fsListSchema,
  fsTreeSchema,
  fsStatSchema,
  fsFindSchema,
  fsSearchSchema,
  fsReadSchema,
  fsWriteSchema,
  fsAppendSchema,
  fsEditSchema,
  fsMkdirSchema,
  fsMoveSchema,
  fsCopySchema,
  fsDeleteSchema
] as const

export const fsToolMap = {
  fs_list: { schema: fsListSchema, handler: fsList },
  fs_tree: { schema: fsTreeSchema, handler: fsTree },
  fs_stat: { schema: fsStatSchema, handler: fsStat },
  fs_find: { schema: fsFindSchema, handler: fsFind },
  fs_search: { schema: fsSearchSchema, handler: fsSearch },
  fs_read: { schema: fsReadSchema, handler: fsRead },
  fs_write: { schema: fsWriteSchema, handler: fsWrite },
  fs_append: { schema: fsAppendSchema, handler: fsAppend },
  fs_edit: { schema: fsEditSchema, handler: fsEdit },
  fs_mkdir: { schema: fsMkdirSchema, handler: fsMkdir },
  fs_move: { schema: fsMoveSchema, handler: fsMove },
  fs_copy: { schema: fsCopySchema, handler: fsCopy },
  fs_delete: { schema: fsDeleteSchema, handler: fsDelete }
} as const

export const toolsSchema = fsToolsSchema
export const toolMap = fsToolMap
