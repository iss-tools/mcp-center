#!/usr/bin/env node
/**
 * 从仓库根的 docs/assets/logo.svg 生成真正的透明底 Electron 跨平台图标：
 *   - apps/electron/build/icon.png  （512×512，Linux 与运行时窗口图标）
 *   - apps/electron/build/icon.icns （macOS 多分辨率 .icns，按 Big Sur+ 视觉边距缩放）
 *   - apps/electron/build/icon.ico  （Windows 多分辨率 .ico，内嵌透明 PNG 帧）
 *
 * 使用 Electron 内置 Chromium Canvas 离屏栅格化 SVG（与 DPI 无关、100% 透明底、无白边），
 * 避免 macOS `qlmanage` 强制垫白色背景导致图标外框出现白边。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const electronDir = path.resolve(__dirname, '..')
const repoRoot = path.resolve(electronDir, '..', '..')
const svgPath = path.join(repoRoot, 'docs/assets/logo.svg')
const buildDir = path.join(electronDir, 'build')

if (!fs.existsSync(svgPath)) {
  throw new Error(`未找到源 logo：${svgPath}`)
}

const electronBin = path.join(
  electronDir,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron.cmd' : 'electron'
)
if (!fs.existsSync(electronBin)) {
  throw new Error(`未找到本地 Electron 可执行文件：${electronBin}，请先运行 pnpm install`)
}

fs.mkdirSync(buildDir, { recursive: true })
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-center-icons-'))

/**
 * 将多张 PNG 封装为标准 Windows .ico（PNG-compressed ICO，Vista+ / NSIS / Electron 原生支持）。
 */
function buildIco(entries) {
  const headerSize = 6
  const dirEntrySize = 16
  let offset = headerSize + dirEntrySize * entries.length

  const header = Buffer.alloc(headerSize)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // type: 1 = icon
  header.writeUInt16LE(entries.length, 4)

  const dirEntries = []
  for (const { size, data } of entries) {
    const dir = Buffer.alloc(dirEntrySize)
    dir.writeUInt8(size >= 256 ? 0 : size, 0)
    dir.writeUInt8(size >= 256 ? 0 : size, 1)
    dir.writeUInt8(0, 2)
    dir.writeUInt8(0, 3)
    dir.writeUInt16LE(1, 4)
    dir.writeUInt16LE(32, 6)
    dir.writeUInt32LE(data.length, 8)
    dir.writeUInt32LE(offset, 12)
    offset += data.length
    dirEntries.push(dir)
  }

  return Buffer.concat([header, ...dirEntries, ...entries.map((entry) => entry.data)])
}

/**
 * 启动一次性离屏 Electron 脚本，用 Chromium Canvas 将 SVG 渲染为各尺寸透明 PNG。
 */
function renderTransparentPngs(jobs) {
  const helperScript = path.join(tmpDir, 'render-svg.cjs')
  const jobsFile = path.join(tmpDir, 'jobs.json')
  fs.writeFileSync(jobsFile, JSON.stringify(jobs), 'utf8')

  const svgBase64 = fs.readFileSync(svgPath).toString('base64')
  const helperCode = `
const fs = require('node:fs')
const { app, BrowserWindow } = require('electron')

app.dock?.hide()
app.whenReady().then(async () => {
  const jobs = JSON.parse(fs.readFileSync(${JSON.stringify(jobsFile)}, 'utf8'))
  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true, contextIsolation: false, nodeIntegration: false }
  })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><html><body style="margin:0;background:transparent"></body></html>'))
  const defaultSvgDataUrl = 'data:image/svg+xml;base64,${svgBase64}'

  for (const job of jobs) {
    const jobSvgDataUrl = job.svgBase64 ? 'data:image/svg+xml;base64,' + job.svgBase64 : defaultSvgDataUrl
    const dataUrl = await win.webContents.executeJavaScript(\`
      new Promise((resolve, reject) => {
        const img = new Image()
        img.onload = () => {
          const size = \${job.size}
          const scale = \${job.scale ?? 1}
          const canvas = document.createElement('canvas')
          canvas.width = size
          canvas.height = size
          const ctx = canvas.getContext('2d')
          ctx.clearRect(0, 0, size, size)
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'
          const drawSize = Math.round(size * scale)
          const offset = Math.round((size - drawSize) / 2)
          if (\${Boolean(job.shadow)}) {
            ctx.shadowColor = 'rgba(0, 0, 0, 0.22)'
            ctx.shadowBlur = Math.max(1, Math.round(size * 0.022))
            ctx.shadowOffsetX = 0
            ctx.shadowOffsetY = Math.max(1, Math.round(size * 0.01))
          }
          ctx.drawImage(img, offset, offset, drawSize, drawSize)
          resolve(canvas.toDataURL('image/png'))
        }
        img.onerror = (err) => reject(err)
        img.src = \${JSON.stringify(jobSvgDataUrl)}
      })
    \`)
    const base64 = dataUrl.replace(/^data:image\\/png;base64,/, '')
    fs.writeFileSync(job.out, Buffer.from(base64, 'base64'))
  }
  win.destroy()
  app.exit(0)
}).catch((err) => {
  console.error(err)
  app.exit(1)
})
`
  fs.writeFileSync(helperScript, helperCode, 'utf8')
  const childEnv = { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' }
  delete childEnv.ELECTRON_RUN_AS_NODE
  execFileSync(electronBin, [helperScript], {
    stdio: 'inherit',
    env: childEnv
  })
}

try {
  const iconPng = path.join(buildDir, 'icon.png')
  const iconsetDir = path.join(tmpDir, 'icon.iconset')
  fs.mkdirSync(iconsetDir, { recursive: true })

  // macOS Big Sur+ 图标规范：1024 画布内圆角主体约占 824px；
  // logo.svg 自身主体占 144/160 = 90%，乘以 scale 0.905 ≈ 81.5%（约 834px）并带柔和阴影，与原生 Dock 图标视觉对齐。
  const macScale = 0.905
  const macEntries = [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512],
    ['icon_512x512@2x.png', 1024]
  ]

  const winSizes = [16, 24, 32, 48, 64, 128, 256]

  const traySvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#000000" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="5" y="5" width="14" height="14" rx="4"/>' +
    '<path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>' +
    '<polyline points="8.5 14.5 11.5 12 8.5 9.5"/>' +
    '<line x1="13" y1="14.5" x2="16" y2="14.5"/>' +
    '</svg>'
  const traySvgBase64 = Buffer.from(traySvg).toString('base64')

  const jobs = [
    { out: iconPng, size: 512, scale: 1, shadow: false },
    { out: path.join(buildDir, 'trayTemplate.png'), size: 18, scale: 1, shadow: false, svgBase64: traySvgBase64 },
    { out: path.join(buildDir, 'trayTemplate@2x.png'), size: 36, scale: 1, shadow: false, svgBase64: traySvgBase64 },
    ...macEntries.map(([name, size]) => ({
      out: path.join(iconsetDir, name),
      size,
      scale: macScale,
      shadow: size >= 64
    })),
    ...winSizes.map((size) => ({
      out: path.join(tmpDir, `win-${size}.png`),
      size,
      scale: 1,
      shadow: false
    }))
  ]

  renderTransparentPngs(jobs)

  // 生成 Windows .ico
  const icoEntries = winSizes.map((size) => ({
    size,
    data: fs.readFileSync(path.join(tmpDir, `win-${size}.png`))
  }))
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), buildIco(icoEntries))

  // 生成 macOS .icns（需要 macOS iconutil）
  if (process.platform === 'darwin') {
    execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', path.join(buildDir, 'icon.icns')], { stdio: 'pipe' })
    console.log('[electron] 已生成透明底应用图标：build/icon.png、build/icon.icns、build/icon.ico')
  } else {
    console.log(
      '[electron] 已生成透明底应用图标：build/icon.png、build/icon.ico（.icns 需在 macOS 下通过 iconutil 生成）'
    )
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}
