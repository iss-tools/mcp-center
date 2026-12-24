#!/usr/bin/env node
/**
 * 发布规范校验（release gate）
 *
 * 校验内容：
 *   1. 根包与各工作区包的 version 都是合法 semver；
 *   2. 发布 tag 形如 vX.Y.Z（可带预发布后缀 -beta.1），且与根包 version 一致；
 *   3. CHANGELOG.md 中存在该版本的小节（由 `pnpm run release` 自动生成）。
 *
 * 用法：
 *   node scripts/release/verify-release.mjs              # 校验当前版本状态
 *   node scripts/release/verify-release.mjs --tag v0.2.0 # 推送 tag / CI 时校验指定 tag
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { root, workspaceDirs } from '../lib/workspaces.mjs'
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

const problems = []
const warnings = []
const notes = []

const fail = (message) => problems.push(message)
const warn = (message) => warnings.push(message)

function argValue(name) {
  const index = process.argv.indexOf(name)
  if (index === -1) return undefined
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) {
    console.error(`✗ ${name} 缺少取值`)
    process.exit(2)
  }
  return value
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail(`${file} 不是合法 JSON：${error.message}`)
    return null
  }
}

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

function latestTag() {
  try {
    return git(['describe', '--tags', '--abbrev=0'])
  } catch {
    return undefined
  }
}

function changelogHas(version) {
  const file = join(root, 'CHANGELOG.md')
  if (!existsSync(file)) return false
  const text = readFileSync(file, 'utf8')
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^#{1,3}\\s*\\[?v?${escaped}\\]?(?:\\([^)]*\\))?(?:\\s|$)`, 'm').test(text)
}

// 1. 版本号合法性
const rootPkg = readJson(join(root, 'package.json'))
const rootVersion = rootPkg?.version
if (!rootVersion) fail('根 package.json 缺少 version 字段')
else if (!SEMVER.test(rootVersion)) fail(`根 package.json version「${rootVersion}」不是合法 semver`)

const lockstepPrivateDirs = new Set([resolve(root, 'apps/electron'), resolve(root, 'apps/tauri')])
const independent = []
for (const dir of workspaceDirs()) {
  const pkg = readJson(join(dir, 'package.json'))
  if (!pkg) continue
  const name = pkg.name ?? dir
  if (!pkg.version) fail(`${name} 缺少 version 字段`)
  else if (!SEMVER.test(pkg.version)) fail(`${name} 的 version「${pkg.version}」不是合法 semver`)
  else if (rootVersion && pkg.version !== rootVersion) {
    if (lockstepPrivateDirs.has(resolve(dir)) || pkg.private !== true) {
      fail(
        `${name} 版本（${pkg.version}）与根 package.json 版本（${rootVersion}）不一致，请先执行 pnpm run sync:version`
      )
    } else {
      independent.push(`${name}@${pkg.version}`)
    }
  }
}

// 校验 Tauri 的 tauri.conf.json 与 Cargo.toml 版本一致
const tauriConfPath = join(root, 'apps/tauri/src-tauri/tauri.conf.json')
if (rootVersion && existsSync(tauriConfPath)) {
  const conf = readJson(tauriConfPath)
  if (conf && conf.version !== rootVersion) {
    fail(`apps/tauri/src-tauri/tauri.conf.json 版本（${conf.version}）与根版本（${rootVersion}）不一致`)
  }
}
const cargoTomlPath = join(root, 'apps/tauri/src-tauri/Cargo.toml')
if (rootVersion && existsSync(cargoTomlPath)) {
  const raw = readFileSync(cargoTomlPath, 'utf8')
  const matchedCargo = /^version\s*=\s*"([^"]+)"/m.exec(raw)
  if (matchedCargo && matchedCargo[1] !== rootVersion) {
    fail(`apps/tauri/src-tauri/Cargo.toml 版本（${matchedCargo[1]}）与根版本（${rootVersion}）不一致`)
  }
}
if (independent.length > 0) {
  notes.push(`工作区包独立版本：${independent.join('、')}；release-it 只提升根包版本`)
}

// 2. tag 与版本一致性
const tag = argValue('--tag') ?? latestTag()
if (!tag) {
  notes.push('仓库还没有发布 tag，首次 `pnpm run release` 会自动生成 vX.Y.Z')
} else {
  const matched = TAG.exec(tag)
  const tagVersion = tag.slice(1)
  if (!matched) {
    fail(`tag「${tag}」不符合 vX.Y.Z 规范（预发布可写 v0.2.0-beta.1）`)
  } else if (rootVersion && tagVersion !== rootVersion) {
    fail(`tag「${tag}」与根 package.json 版本 v${rootVersion} 不一致，请先执行 pnpm run release 再推 tag`)
  }

  // 3. 变更日志
  if (matched && !changelogHas(tagVersion)) {
    fail(`CHANGELOG.md 中没有 v${tagVersion} 的小节，请用 pnpm run release 生成变更日志`)
  }
}

// 4. 提示：tag 尚未纳入提交记录时给出提醒
if (tag && rootVersion === tag.slice(1)) {
  try {
    const head = git(['rev-parse', 'HEAD'])
    const tagged = git(['rev-list', '-n', '1', tag])
    if (head !== tagged)
      warn(`tag「${tag}」指向 ${tagged.slice(0, 7)}，当前 HEAD 是 ${head.slice(0, 7)}，发布后又有新提交`)
  } catch {
    warn(`无法解析 tag「${tag}」指向的提交`)
  }
}

for (const note of notes) console.log(`• ${note}`)
for (const message of warnings) console.warn(`! ${message}`)

if (problems.length > 0) {
  for (const message of problems) console.error(`✗ ${message}`)
  console.error(`\n发布规范校验未通过（${problems.length} 项）`)
  process.exit(1)
}

console.log(`✓ 发布规范校验通过${tag ? `（${tag}）` : ''}`)
