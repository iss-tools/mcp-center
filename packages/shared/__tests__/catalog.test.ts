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
  it('命令、写文件、删除、提交都算高危', () => {
    expect(isHighRiskTool(tool('local', 'sh_run'))).toBe(true)
    expect(isHighRiskTool(tool('local', 'sh_job_output'))).toBe(true)
    expect(isHighRiskTool(tool('local', 'fs_write'))).toBe(true)
    expect(isHighRiskTool(tool('local', 'fs_edit'))).toBe(true)
    expect(isHighRiskTool(tool('local', 'fs_delete'))).toBe(true)
    expect(isHighRiskTool(tool('local', 'git_commit'))).toBe(true)
    expect(isHighRiskTool(tool('third-party', 'delete_repository'))).toBe(true)
  })

  it('只读查询不算高危', () => {
    expect(isHighRiskTool(tool('local', 'fs_read'))).toBe(false)
    expect(isHighRiskTool(tool('local', 'fs_list'))).toBe(false)
    expect(isHighRiskTool(tool('local', 'git_status'))).toBe(false)
    expect(isHighRiskTool(tool('local', 'probe_echo'))).toBe(false)
    expect(isHighRiskTool(tool('docs', 'search'))).toBe(false)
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
