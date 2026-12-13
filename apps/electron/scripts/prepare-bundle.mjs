import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const electronDir = path.resolve(__dirname, '..')
const repoRoot = path.resolve(electronDir, '../..')

const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
const rootVersion = typeof rootPkg.version === 'string' && rootPkg.version.trim() ? rootPkg.version.trim() : '0.0.0'

const serverEntry = path.join(repoRoot, 'apps/server/dist/index.js')
const workerEntry = path.join(repoRoot, 'apps/worker/dist/index.js')
const webDist = path.join(repoRoot, 'apps/web/dist')
const resourcesDir = path.join(electronDir, 'resources')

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
console.log('[electron] 已生成打包资源：resources/server、resources/worker、resources/web')
