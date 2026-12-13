import { describe, expect, it } from 'vitest'
import { gitCommitSchema, gitToolMap, gitToolsSchema } from '../src/index.js'

describe('Git 工具集 schema 与 map', () => {
  it('导出完整 tools schema 与 tool map，只读工具为 read，commit 为 execute', () => {
    expect(gitToolsSchema.map((s) => s.name)).toEqual(['git_status', 'git_diff', 'git_log', 'git_branch', 'git_commit'])
    expect(Object.keys(gitToolMap)).toEqual(['git_status', 'git_diff', 'git_log', 'git_branch', 'git_commit'])
    for (const name of ['git_status', 'git_diff', 'git_log', 'git_branch'] as const) {
      expect(gitToolMap[name].schema.operation).toBe('read')
    }
    expect(gitCommitSchema.operation).toBe('execute')
  })
})
