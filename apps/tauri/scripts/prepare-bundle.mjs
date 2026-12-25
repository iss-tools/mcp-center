import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const tauriDir = path.resolve(__dirname, '..')
const repoRoot = path.resolve(tauriDir, '../..')

const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
const rootVersion = typeof rootPkg.version === 'string' && rootPkg.version.trim() ? rootPkg.version.trim() : '0.0.0'

const serverEntry = path.join(repoRoot, 'apps/server/dist/cli.js')
const workerEntry = path.join(repoRoot, 'apps/worker/dist/index.js')
const webDist = path.join(repoRoot, 'apps/web/dist')
const resourcesDir = path.join(tauriDir, 'src-tauri', 'resources')
const iconsDir = path.join(tauriDir, 'src-tauri', 'icons')
const sourceIconsDir = path.join(repoRoot, 'apps/electron/build')

for (const required of [serverEntry, workerEntry, path.join(webDist, 'index.html')]) {
  if (!fs.existsSync(required)) {
    throw new Error(`缺少前置构建产物：${required}，请先在仓库根目录执行 pnpm run build`)
  }
}

fs.rmSync(resourcesDir, { recursive: true, force: true })
fs.mkdirSync(path.join(resourcesDir, 'server'), { recursive: true })
fs.mkdirSync(path.join(resourcesDir, 'worker'), { recursive: true })

// 为 ESM 单文件包提供 createRequire，兼容内部依赖里的 CJS 模块加载（如 ws）。
const cjsShim =
  "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"

await Promise.all([
  build({
    entryPoints: [serverEntry],
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    define: { __MCP_CENTER_VERSION__: JSON.stringify(rootVersion) },
    banner: { js: cjsShim },
    outfile: path.join(resourcesDir, 'server/index.mjs')
  }),
  build({
    entryPoints: [workerEntry],
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    define: { __MCP_CENTER_VERSION__: JSON.stringify(rootVersion) },
    banner: { js: cjsShim },
    outfile: path.join(resourcesDir, 'worker/index.mjs')
  })
])

fs.cpSync(webDist, path.join(resourcesDir, 'web'), { recursive: true })

// 同步共享的桌面端应用图标与托盘模板图标
if (fs.existsSync(sourceIconsDir)) {
  fs.mkdirSync(iconsDir, { recursive: true })
  for (const name of ['icon.png', 'icon.icns', 'icon.ico', 'trayTemplate.png', 'trayTemplate@2x.png']) {
    const src = path.join(sourceIconsDir, name)
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(iconsDir, name))
    }
  }
}

// 确保 Tauri frontendDist (apps/tauri/dist/index.html) 在全新检出环境（如 CI）中存在
const tauriFrontendDist = path.join(tauriDir, 'dist')
const tauriIndexHtml = path.join(tauriFrontendDist, 'index.html')
if (!fs.existsSync(tauriIndexHtml)) {
  fs.mkdirSync(tauriFrontendDist, { recursive: true })
  fs.writeFileSync(
    tauriIndexHtml,
    `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>MCP Center</title>
    <style>
      body {
        margin: 0;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        background: #f8fafc;
        color: #475569;
        display: flex;
        align-items: center;
        justify-content: center;
        min-height: 100vh;
        font-size: 13px;
      }
    </style>
  </head>
  <body>
    <p>Starting MCP Center…</p>
  </body>
</html>
`
  )
}

console.log('[tauri] 已生成打包资源：src-tauri/resources/{server,worker,web} 并同步图标')
