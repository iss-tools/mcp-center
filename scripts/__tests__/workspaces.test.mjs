import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { root, workspaceDirs, workspacePatterns, workspaceScopes } from '../lib/workspaces.mjs'

describe('workspace 解析', () => {
  it('读到 pnpm-workspace.yaml 里的四类目录', () => {
    const patterns = workspacePatterns()
    for (const expected of ['apps/*', 'packages/*', 'mcps/*', 'plugins/*']) {
      expect(patterns).toContain(expected)
    }
  })

  it('每个目录都有 package.json', () => {
    const dirs = workspaceDirs()
    expect(dirs.length).toBeGreaterThanOrEqual(4)
    for (const dir of dirs) {
      expect(fs.existsSync(path.join(dir, 'package.json'))).toBe(true)
      expect(dir.startsWith(root)).toBe(true)
    }
  })

  it('scope 直接来自目录名', () => {
    const scopes = workspaceScopes()
    // apps / packages / mcps / plugins 四类目录各取一个代表
    for (const expected of ['server', 'web', 'worker', 'core', 'mcp-kit', 'files', 'git', 'shell', 'policy-guard']) {
      expect(scopes).toContain(expected)
    }
    expect(scopes).toEqual([...scopes].sort())
  })
})
