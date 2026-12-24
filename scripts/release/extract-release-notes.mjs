#!/usr/bin/env node
/**
 * 从 CHANGELOG.md 提取指定版本的更新说明，供 GitHub Release 的 body_path 使用，
 * 保证仓库变更日志与 Release 页面内容一致。
 *
 * 用法：
 *   node scripts/release/extract-release-notes.mjs --tag v0.2.2
 *   node scripts/release/extract-release-notes.mjs --tag v0.2.2 --out .tmp/release-notes.md
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { root } from '../lib/workspaces.mjs'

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

const rawTag = argValue('--tag')
if (!rawTag) {
  console.error('✗ 请通过 --tag 指定要提取的版本（例如 --tag v0.2.2）')
  process.exit(2)
}

const version = rawTag.replace(/^v/, '').trim()
if (!version) {
  console.error(`✗ 非法版本标识：${rawTag}`)
  process.exit(2)
}

const changelogPath = join(root, 'CHANGELOG.md')
if (!existsSync(changelogPath)) {
  console.error(`✗ 未找到 CHANGELOG.md：${changelogPath}`)
  process.exit(1)
}

const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const headingPattern = new RegExp(`^#{1,3}\\s*\\[?v?${escaped}\\]?(?:\\(([^)]*)\\))?(?:\\s|$)`)
const nextSectionPattern = /^#{1,2}\s+/

const lines = readFileSync(changelogPath, 'utf8').split(/\r?\n/)
const startIndex = lines.findIndex((line) => headingPattern.test(line))

if (startIndex === -1) {
  console.error(`✗ CHANGELOG.md 中未找到 v${version} 的小节`)
  process.exit(1)
}

const headingMatch = headingPattern.exec(lines[startIndex])
const compareUrl = headingMatch?.[1]?.trim()

let endIndex = lines.length
for (let i = startIndex + 1; i < lines.length; i += 1) {
  if (nextSectionPattern.test(lines[i])) {
    endIndex = i
    break
  }
}

const body = lines
  .slice(startIndex + 1, endIndex)
  .join('\n')
  .trim()

if (!body) {
  console.error(`✗ CHANGELOG.md 中 v${version} 的更新说明为空`)
  process.exit(1)
}

const output = compareUrl ? `${body}\n\n**Full Changelog**: ${compareUrl}\n` : `${body}\n`
const outArg = argValue('--out')

if (outArg) {
  const outPath = resolve(root, outArg)
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, output, 'utf8')
  console.log(`✓ 已提取 v${version} 更新说明至 ${outArg}`)
} else {
  process.stdout.write(output)
}
