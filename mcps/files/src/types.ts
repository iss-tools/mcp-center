export interface FsContext {
  workspace: string
  /** 移入回收站实现；省略时使用默认回收站目录。 */
  moveToTrash?(targetPath: string): Promise<string>
}

export interface FsEntry {
  name: string
  type: 'dir' | 'link' | 'file'
  size: number
  modified: string
}

export interface FsListResult {
  path: string
  relative: string
  count: number
  entries: FsEntry[]
}

export interface EditResult {
  updated: string
  count: number
}
