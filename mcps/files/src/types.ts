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

export interface FsStatResult {
  path: string
  relative: string
  exists: boolean
  type?: 'file' | 'dir' | 'link' | 'other'
  size?: number
  modified?: string
  created?: string
  isSymlink?: boolean
  realPath?: string
}

export interface FsFindMatch {
  path: string
  type: 'file' | 'dir' | 'link'
  size: number
}

export interface FsFindResult {
  path: string
  relative: string
  count: number
  truncated: boolean
  matches: FsFindMatch[]
}

export interface FsSearchMatch {
  file: string
  line: number
  column: number
  text: string
  before?: string[]
  after?: string[]
}

export interface FsSearchResult {
  path: string
  relative: string
  query: string
  count: number
  truncated: boolean
  matches: FsSearchMatch[]
}

export interface FsTreeResult {
  path: string
  relative: string
  count: number
  truncated: boolean
  tree: string
}

export interface EditResult {
  updated: string
  count: number
}
