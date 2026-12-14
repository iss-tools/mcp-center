import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  gitAdd,
  gitBlame,
  gitBranch,
  gitBranchDelete,
  gitCheckout,
  gitCommit,
  gitCommitSchema,
  gitMerge,
  gitRemote,
  gitReset,
  gitRestore,
  gitShow,
  gitStash,
  gitStatus,
  gitToolMap,
  gitToolsSchema
} from '../src/index.js'

let repoDir: string

function gitSync(args: string[]): string {
  return execFileSync('git', args, { cwd: repoDir, encoding: 'utf8' }).trim()
}

beforeAll(() => {
  repoDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-git-')))
  gitSync(['init', '-b', 'main'])
  gitSync(['config', 'user.email', 'test@example.com'])
  gitSync(['config', 'user.name', 'Test User'])
  fs.writeFileSync(path.join(repoDir, 'a.txt'), 'v1\n', 'utf8')
  gitSync(['add', 'a.txt'])
  gitSync(['commit', '-m', 'init'])
})

afterAll(() => {
  fs.rmSync(repoDir, { recursive: true, force: true })
})

describe('Git 工具集 schema、map 与核心操作', () => {
  it('导出完整 tools schema 与 tool map，按操作级别分类', () => {
    const expected = [
      'git_status',
      'git_diff',
      'git_log',
      'git_show',
      'git_blame',
      'git_remote',
      'git_branch',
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
    ]
    expect(gitToolsSchema.map((s) => s.name)).toEqual(expected)
    expect(Object.keys(gitToolMap)).toEqual(expected)

    for (const name of [
      'git_status',
      'git_diff',
      'git_log',
      'git_show',
      'git_blame',
      'git_remote',
      'git_branch'
    ] as const) {
      expect(gitToolMap[name].schema.operation).toBe('read')
    }
    for (const name of ['git_add', 'git_restore'] as const) {
      expect(gitToolMap[name].schema.operation).toBe('write')
    }
    for (const name of [
      'git_branch_delete',
      'git_reset',
      'git_checkout',
      'git_merge',
      'git_stash',
      'git_commit',
      'git_fetch',
      'git_pull',
      'git_push'
    ] as const) {
      expect(gitToolMap[name].schema.operation).toBe('execute')
    }
    expect(gitCommitSchema.operation).toBe('execute')
  })

  it('gitShow / gitBlame / gitRemote / gitAdd / gitRestore / gitStash / gitCheckout / gitMerge / gitBranchDelete / gitReset 闭环可用', async () => {
    const ctx = { workspace: repoDir }

    expect(await gitShow({ ref: 'HEAD', statOnly: true }, ctx)).toContain('init')
    expect(await gitBlame({ file: 'a.txt', startLine: 1, endLine: 1 }, ctx)).toContain('v1')
    expect(await gitRemote({}, ctx)).toBe('(没有配置远程仓库)')

    fs.writeFileSync(path.join(repoDir, 'a.txt'), 'v2\n', 'utf8')
    await gitAdd({ paths: ['a.txt'] }, ctx)
    expect(await gitStatus({}, ctx)).toContain('M  a.txt')

    await gitRestore({ paths: ['a.txt'], staged: true }, ctx)
    expect(await gitStatus({}, ctx)).toContain(' M a.txt')

    await gitStash({ action: 'push', message: 'wip-change' }, ctx)
    expect(await gitStash({ action: 'list' }, ctx)).toContain('wip-change')
    expect(fs.readFileSync(path.join(repoDir, 'a.txt'), 'utf8')).toBe('v1\n')

    await gitStash({ action: 'pop' }, ctx)
    expect(fs.readFileSync(path.join(repoDir, 'a.txt'), 'utf8')).toBe('v2\n')

    await gitCheckout({ branch: 'feat/demo', create: true }, ctx)
    expect(await gitBranch({}, ctx)).toContain('* feat/demo')

    await gitAdd({ all: true }, ctx)
    await gitCommit({ message: 'update a' }, ctx)
    expect(await gitShow({ ref: 'HEAD', statOnly: true }, ctx)).toContain('update a')

    await gitCheckout({ branch: 'main' }, ctx)
    await gitMerge({ branch: 'feat/demo' }, ctx)
    expect(fs.readFileSync(path.join(repoDir, 'a.txt'), 'utf8')).toBe('v2\n')

    await gitBranchDelete({ branch: 'feat/demo' }, ctx)
    expect(await gitBranch({}, ctx)).not.toContain('feat/demo')

    await gitReset({ mode: 'soft', ref: 'HEAD~1' }, ctx)
    expect(await gitStatus({}, ctx)).toContain('M  a.txt')
    await gitReset({ mode: 'hard', ref: 'HEAD' }, ctx)
    expect(fs.readFileSync(path.join(repoDir, 'a.txt'), 'utf8')).toBe('v1\n')
  })

  it('拒绝以 "-" 开头的 ref/branch 参数，防止选项注入', async () => {
    const ctx = { workspace: repoDir }
    await expect(gitShow({ ref: '--exec=whoami' }, ctx)).rejects.toThrow('不能以 "-" 开头')
    await expect(gitCheckout({ branch: '--orphan' }, ctx)).rejects.toThrow('不能以 "-" 开头')
    await expect(gitReset({ ref: '--hard' }, ctx)).rejects.toThrow('不能以 "-" 开头')
  })
})
