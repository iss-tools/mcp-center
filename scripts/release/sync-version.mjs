#!/usr/bin/env node
/**
 * 将仓库根 package.json 的版本号同步到需要保持一致的发布包（如 Electron 桌面端），
 * 避免 `release-it` 仅升级根版本导致打包出的桌面安装包仍显示旧版本号。
 *
 * 用法：
 *   node scripts/release/sync-version.mjs          # 使用根 package.json 的 version
 *   node scripts/release/sync-version.mjs 0.2.0    # 显式指定目标版本
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { root } from '../lib/workspaces.mjs'

const TARGETS = ['apps/electron/package.json']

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
  writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
  console.log(`[sync-version] ${rel} -> ${version}`)
}
