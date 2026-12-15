#!/usr/bin/env node
/**
 * 发包前离线冒烟校验：
 * 1. 使用 pnpm pack 打包全部公开子包（验证 workspace:* 自动转换为真实版本号）
 * 2. 检查核心主包 @iss-ai/mcp-center 是否包含 dist/index.js 与 public/index.html
 * 3. 检查 @iss-ai/mcp-center-ui 是否包含 dist/index.js、dist/index.d.ts、dist/style.css、dist/preset.js
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { root } from '../lib/workspaces.mjs'

const PUBLIC_DIRS = [
  'packages/shared',
  'packages/plugin-sdk',
  'packages/mcp-kit',
  'packages/core',
  'packages/client',
  'packages/sdk',
  'packages/ui',
  'mcps/files',
  'mcps/git',
  'mcps/shell',
  'plugins/policy-guard',
  'apps/worker',
  'apps/server'
]

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-center-pack-'))
const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

function listTarEntries(tgzPath) {
  const output = execFileSync('tar', ['-tzf', tgzPath], { encoding: 'utf8' })
  return output.split('\n').filter(Boolean)
}

function readTarPackageJson(tgzPath) {
  const output = execFileSync('tar', ['-xOzf', tgzPath, 'package/package.json'], { encoding: 'utf8' })
  return JSON.parse(output)
}

try {
  const tarballs = new Map()
  for (const rel of PUBLIC_DIRS) {
    const dir = path.join(root, rel)
    const stdout = execFileSync(pnpmBin, ['pack', '--pack-destination', tmpDir], {
      cwd: dir,
      encoding: 'utf8'
    }).trim()
    const tgz = stdout.split('\n').pop()?.trim()
    if (!tgz || !fs.existsSync(tgz)) {
      throw new Error(`打包失败：${rel} 未生成 tarball`)
    }
    const pkg = readTarPackageJson(tgz)
    const allDeps = { ...pkg.dependencies, ...pkg.peerDependencies }
    for (const [dep, range] of Object.entries(allDeps)) {
      if (String(range).startsWith('workspace:')) {
        throw new Error(`${pkg.name} 的依赖 ${dep} 仍包含 workspace: 协议（${range}）`)
      }
    }
    tarballs.set(pkg.name, { tgz, entries: listTarEntries(tgz), pkg })
    console.log(`[pack-smoke] ✓ ${pkg.name}@${pkg.version} (${path.basename(tgz)})`)
  }

  const cli = tarballs.get('@iss-ai/mcp-center')
  if (!cli) throw new Error('缺少主包 @iss-ai/mcp-center')
  for (const required of [
    'package/dist/cli.js',
    'package/dist/index.js',
    'package/dist/index.d.ts',
    'package/public/index.html'
  ]) {
    if (!cli.entries.includes(required)) {
      throw new Error(`@iss-ai/mcp-center 缺少必要产物：${required}`)
    }
  }

  const client = tarballs.get('@iss-ai/mcp-center-client')
  if (!client) throw new Error('缺少客户端包 @iss-ai/mcp-center-client')
  for (const required of ['package/dist/index.js', 'package/dist/index.d.ts']) {
    if (!client.entries.includes(required)) {
      throw new Error(`@iss-ai/mcp-center-client 缺少必要产物：${required}`)
    }
  }

  const sdk = tarballs.get('@iss-ai/mcp-center-sdk')
  if (!sdk) throw new Error('缺少 SDK 包 @iss-ai/mcp-center-sdk')
  for (const required of ['package/dist/index.js', 'package/dist/index.d.ts']) {
    if (!sdk.entries.includes(required)) {
      throw new Error(`@iss-ai/mcp-center-sdk 缺少必要产物：${required}`)
    }
  }

  const ui = tarballs.get('@iss-ai/mcp-center-ui')
  if (!ui) throw new Error('缺少 UI 包 @iss-ai/mcp-center-ui')
  for (const required of [
    'package/dist/index.js',
    'package/dist/index.d.ts',
    'package/dist/style.css',
    'package/dist/preset.js'
  ]) {
    if (!ui.entries.includes(required)) {
      throw new Error(`@iss-ai/mcp-center-ui 缺少必要产物：${required}`)
    }
  }

  console.log(`[pack-smoke] 全部 ${PUBLIC_DIRS.length} 个公开包打包与内容校验通过`)
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
