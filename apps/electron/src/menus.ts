import fs from 'node:fs'
import path from 'node:path'
import { Menu, app, clipboard, nativeImage, shell, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import type { DesktopPrefs } from './prefs.js'
import { desktopStrings } from './strings.js'

function parseHttpUrl(value: string): URL | null {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null
  } catch {
    return null
  }
}

export function resolveAppIcon(appDir: string): Electron.NativeImage | undefined {
  const iconPath = path.join(appDir, 'build', 'icon.png')
  if (!fs.existsSync(iconPath)) return undefined
  const img = nativeImage.createFromPath(iconPath)
  return img.isEmpty() ? undefined : img
}

/**
 * 托盘图标：
 * - macOS 菜单栏优先加载 build/trayTemplate.png（Electron 自动识别 @2x 变体并作为 template image 适配明暗顶栏）；
 * - Windows / Linux 直接使用彩色应用 Logo。
 */
export function createTrayIcon(appDir: string): Electron.NativeImage {
  if (process.platform === 'darwin') {
    const templatePath = path.join(appDir, 'build', 'trayTemplate.png')
    if (fs.existsSync(templatePath)) {
      const img = nativeImage.createFromPath(templatePath)
      if (!img.isEmpty()) {
        img.setTemplateImage(true)
        return img
      }
    }
    const appIcon = resolveAppIcon(appDir)
    if (appIcon) {
      const resized = appIcon.resize({ width: 18, height: 18, quality: 'best' })
      resized.setTemplateImage(true)
      return resized
    }
    return nativeImage.createEmpty()
  }

  const appIcon = resolveAppIcon(appDir)
  if (appIcon) return appIcon.resize({ width: 16, height: 16, quality: 'best' })
  return nativeImage.createEmpty()
}

export function attachContextMenu(win: BrowserWindow): void {
  win.webContents.on('context-menu', (_event, params) => {
    const labels = desktopStrings()
    const items: MenuItemConstructorOptions[] = []

    if (params.isEditable) {
      items.push(
        { label: labels.menuUndo, role: 'undo', enabled: params.editFlags.canUndo },
        { label: labels.menuRedo, role: 'redo', enabled: params.editFlags.canRedo },
        { type: 'separator' },
        { label: labels.menuCut, role: 'cut', enabled: params.editFlags.canCut },
        { label: labels.menuCopy, role: 'copy', enabled: params.editFlags.canCopy },
        { label: labels.menuPaste, role: 'paste', enabled: params.editFlags.canPaste },
        { label: labels.menuSelectAll, role: 'selectAll', enabled: params.editFlags.canSelectAll }
      )
    } else if (params.selectionText.trim()) {
      items.push({ label: labels.menuCopy, role: 'copy' }, { label: labels.menuSelectAll, role: 'selectAll' })
    }

    if (params.linkURL && parseHttpUrl(params.linkURL)) {
      if (items.length > 0) items.push({ type: 'separator' })
      const safeLink = params.linkURL
      items.push(
        { label: labels.ctxCopyLink, click: () => clipboard.writeText(safeLink) },
        { label: labels.ctxOpenLink, click: () => void shell.openExternal(safeLink) }
      )
    }

    if (items.length > 0) {
      Menu.buildFromTemplate(items).popup({ window: win })
    }
  })
}

export function setupApplicationMenu(onQuit: () => void): void {
  const labels = desktopStrings()
  const isMac = process.platform === 'darwin'

  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { label: labels.menuAbout, role: 'about' as const },
              { type: 'separator' as const },
              { label: labels.menuHide, role: 'hide' as const },
              { label: labels.menuHideOthers, role: 'hideOthers' as const },
              { label: labels.menuShowAll, role: 'unhide' as const },
              { type: 'separator' as const },
              { label: labels.quit, accelerator: 'Cmd+Q', click: onQuit }
            ]
          }
        ]
      : []),
    {
      label: labels.menuEdit,
      submenu: [
        { label: labels.menuUndo, role: 'undo' },
        { label: labels.menuRedo, role: 'redo' },
        { type: 'separator' },
        { label: labels.menuCut, role: 'cut' },
        { label: labels.menuCopy, role: 'copy' },
        { label: labels.menuPaste, role: 'paste' },
        { label: labels.menuSelectAll, role: 'selectAll' }
      ]
    },
    {
      label: labels.menuView,
      submenu: [
        { label: labels.menuReload, role: 'reload' },
        { label: labels.menuForceReload, role: 'forceReload' },
        ...(app.isPackaged ? [] : [{ label: labels.menuToggleDevTools, role: 'toggleDevTools' as const }]),
        { type: 'separator' },
        { label: labels.menuResetZoom, role: 'resetZoom' },
        { label: labels.menuZoomIn, role: 'zoomIn' },
        { label: labels.menuZoomOut, role: 'zoomOut' },
        { type: 'separator' },
        { label: labels.menuFullscreen, role: 'togglefullscreen' }
      ]
    },
    {
      label: labels.menuWindow,
      submenu: [
        { label: labels.menuMinimize, role: 'minimize' },
        ...(isMac ? [{ label: labels.menuZoom, role: 'zoom' as const }] : []),
        { label: labels.menuClose, role: 'close' }
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

export interface TrayMenuCallbacks {
  prefs: DesktopPrefs
  supportsLaunchAtLogin: boolean
  onShowWindow: () => void
  onOpenInBrowser: () => void
  onUpdatePrefs: (patch: { minimizeToTray?: boolean; launchAtLogin?: boolean; approvalPopup?: boolean }) => void
  onRestartServer: () => void
  onQuit: () => void
}

export function buildTrayMenu(callbacks: TrayMenuCallbacks): Electron.Menu {
  const labels = desktopStrings()
  return Menu.buildFromTemplate([
    { label: labels.showWindow, click: callbacks.onShowWindow },
    { label: labels.openInBrowser, click: callbacks.onOpenInBrowser },
    { type: 'separator' },
    {
      label: labels.minimizeToTray,
      type: 'checkbox',
      checked: callbacks.prefs.minimizeToTray,
      click: (item) => callbacks.onUpdatePrefs({ minimizeToTray: item.checked })
    },
    {
      label: labels.approvalPopup,
      type: 'checkbox',
      checked: callbacks.prefs.approvalPopup,
      click: (item) => callbacks.onUpdatePrefs({ approvalPopup: item.checked })
    },
    ...(callbacks.supportsLaunchAtLogin
      ? [
          {
            label: labels.launchAtLogin,
            type: 'checkbox' as const,
            checked: callbacks.prefs.launchAtLogin,
            click: (item: Electron.MenuItem) => callbacks.onUpdatePrefs({ launchAtLogin: item.checked })
          }
        ]
      : []),
    { type: 'separator' },
    { label: labels.restartServer, click: callbacks.onRestartServer },
    { type: 'separator' },
    { label: labels.quit, click: callbacks.onQuit }
  ])
}
