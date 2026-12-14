import { describe, expect, it } from 'vitest'
import { highRiskTools, isHighRiskTool, type CatalogTool } from '../src/index.js'

function tool(serverId: string, name: string): CatalogTool {
  return {
    serverId,
    serverName: serverId,
    tool: name,
    qualified: `${serverId}__${name}`,
    description: '',
    inputSchema: { type: 'object' }
  }
}

describe('高危工具识别', () => {
  it('命令、写文件、追加、移动复制、删除、Git 变更操作都算高危', () => {
    for (const name of [
      'sh_run',
      'sh_job_kill',
      'fs_write',
      'fs_append',
      'fs_edit',
      'fs_mkdir',
      'fs_move',
      'fs_copy',
      'fs_delete',
      'git_branch_delete',
      'git_add',
      'git_restore',
      'git_reset',
      'git_checkout',
      'git_merge',
      'git_stash',
      'git_commit',
      'git_fetch',
      'git_pull',
      'git_push'
    ]) {
      expect(isHighRiskTool(tool('local', name))).toBe(true)
    }
    expect(isHighRiskTool(tool('third-party', 'delete_repository'))).toBe(true)
  })

  it('只读查询与无关工具名不算高危', () => {
    for (const name of [
      'fs_read',
      'fs_list',
      'fs_tree',
      'fs_stat',
      'fs_find',
      'fs_search',
      'git_status',
      'git_show',
      'git_blame',
      'git_remote',
      'git_branch',
      'sh_which',
      'sh_job_list',
      'sh_job_output',
      'sh_job_wait'
    ]) {
      expect(isHighRiskTool(tool('local', name))).toBe(false)
    }
    expect(isHighRiskTool(tool('local', 'probe_echo'))).toBe(false)
    expect(isHighRiskTool(tool('docs', 'search'))).toBe(false)
    expect(isHighRiskTool(tool('echo', 'add'))).toBe(false)
  })

  it('名字里含关键字但不成段（例如 rewrite）不误伤', () => {
    expect(isHighRiskTool(tool('x', 'rewrite_cache'))).toBe(false)
    expect(isHighRiskTool(tool('x', 'editing_help'))).toBe(false)
  })

  it('摘要按 qualified 名排序，跨上游一起点名', () => {
    const list = highRiskTools([tool('local', 'sh_run'), tool('local', 'fs_read'), tool('remote', 'fs_delete')])
    expect(list).toEqual(['local__sh_run', 'remote__fs_delete'])
  })
})
