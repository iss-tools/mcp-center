import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const tauriDir = path.resolve(__dirname, '..')
const targetRoot = path.join(tauriDir, 'src-tauri', 'target')
const outDir = path.join(tauriDir, 'release')

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const allowedExt = ['.dmg', '.tar.gz', '.msi', '.exe', '.deb', '.rpm', '.AppImage']
const allowedParents = new Set(['dmg', 'macos', 'msi', 'nsis', 'deb', 'rpm', 'appimage'])

const collected = []

function walk(dir) {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full)
    } else if (entry.isFile()) {
      const parent = path.basename(path.dirname(full)).toLowerCase()
      const grandParent = path.basename(path.dirname(path.dirname(full))).toLowerCase()
      const ext = allowedExt.find((item) => entry.name.endsWith(item))
      if (grandParent === 'bundle' && allowedParents.has(parent) && ext) {
        const stem = entry.name.slice(0, -ext.length).replace(/\s+/g, '-')
        const destName = stem.toLowerCase().includes('tauri') ? `${stem}${ext}` : `${stem}-tauri${ext}`
        fs.copyFileSync(full, path.join(outDir, destName))
        collected.push(destName)
      }
    }
  }
}

walk(targetRoot)

if (collected.length === 0) {
  console.error(`[tauri-release] 未在 ${targetRoot} 下找到可发布的安装包`)
  process.exit(1)
}

for (const name of collected) {
  console.log(`[tauri-release] ${name}`)
}
