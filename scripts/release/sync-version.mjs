#!/usr/bin/env node
/**
 * 将仓库根 package.json 的版本号同步到所有工作区子包，
 * 保证锁步发包时各包版本号与依赖范围一致。
 *
 * 用法：
 *   node scripts/release/sync-version.mjs          # 使用根 package.json 的 version
 *   node scripts/release/sync-version.mjs 0.3.0    # 显式指定目标版本
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { root, workspaceDirs } from '../lib/workspaces.mjs'

const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = process.argv[2]?.trim() || rootPkg.version

if (!version) {
  console.error('✗ 无法确定目标版本号')
  process.exit(1)
}

for (const dir of workspaceDirs()) {
  const file = join(dir, 'package.json')
  const pkg = JSON.parse(readFileSync(file, 'utf8'))
  if (pkg.version === version) continue
  pkg.version = version
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`)
  console.log(`[sync-version] ${relative(root, file)} -> ${version}`)
}
