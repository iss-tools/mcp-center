#!/usr/bin/env node
/**
 * 将仓库根 package.json 的版本号同步到所有公开子包与桌面端包，
 * 保证锁步发包时各包版本号与依赖范围一致。
 *
 * 用法：
 *   node scripts/release/sync-version.mjs          # 使用根 package.json 的 version
 *   node scripts/release/sync-version.mjs 0.3.0    # 显式指定目标版本
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from '../lib/workspaces.mjs'

const TARGETS = [
  'apps/server/package.json',
  'apps/worker/package.json',
  'apps/web/package.json',
  'apps/electron/package.json',
  'packages/shared/package.json',
  'packages/plugin-sdk/package.json',
  'packages/mcp-kit/package.json',
  'packages/core/package.json',
  'packages/ui/package.json',
  'mcps/files/package.json',
  'mcps/git/package.json',
  'mcps/shell/package.json',
  'plugins/policy-guard/package.json'
]

const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = process.argv[2]?.trim() || rootPkg.version

if (!version) {
  console.error('✗ 无法确定目标版本号')
  process.exit(1)
}

for (const rel of TARGETS) {
  const file = join(root, rel)
  const pkg = JSON.parse(readFileSync(file, 'utf8'))
  if (pkg.version === version) continue
  pkg.version = version
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`)
  console.log(`[sync-version] ${rel} -> ${version}`)
}
