#!/usr/bin/env node
/**
 * 为 @iss-ai/mcp-center CLI 包准备运行时资源：
 * 1. 给 dist/cli.js 添加可执行权限
 * 2. 将 apps/web/dist 同步到 apps/server/public，使全局安装或 npx 时自带控制台页面
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cliEntry = path.join(serverDir, 'dist', 'cli.js')
const webDist = path.resolve(serverDir, '../web/dist')
const publicDir = path.join(serverDir, 'public')

if (fs.existsSync(cliEntry)) {
  try {
    fs.chmodSync(cliEntry, 0o755)
  } catch {
    // Windows 等环境忽略 chmod
  }
}

if (fs.existsSync(path.join(webDist, 'index.html'))) {
  fs.rmSync(publicDir, { recursive: true, force: true })
  fs.cpSync(webDist, publicDir, { recursive: true })
} else if (!fs.existsSync(path.join(publicDir, 'index.html'))) {
  console.warn(
    '[prepare-assets] 未找到 apps/web/dist/index.html，跳过拷贝控制台静态资源；发包前请运行根目录 pnpm run build。'
  )
}
