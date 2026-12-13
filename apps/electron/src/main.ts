import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BrowserWindow,
  Menu,
  Tray,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  net,
  screen,
  shell,
  utilityProcess,
  type MenuItemConstructorOptions
} from 'electron'
import { ApprovalWatcher, type ApprovalChangeEvent } from './approval-watcher.js'
import { defaultDesktopPrefs, loadDesktopPrefs, saveDesktopPrefs, type DesktopPrefs } from './prefs.js'
import { DesktopServerManager, resolveRuntimePaths } from './server-manager.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const appDir = path.resolve(__dirname, '..')
const preloadPath = path.join(__dirname, 'preload.cjs')

const POPUP_WIDTH = 416
const POPUP_MIN_HEIGHT = 156
const POPUP_MAX_HEIGHT = 560
const POPUP_DEFAULT_HEIGHT = 280
const POPUP_MARGIN = 16

let mainWindow: BrowserWindow | null = null
let approvalPopupWindow: BrowserWindow | null = null
let approvalPopupHeight = POPUP_DEFAULT_HEIGHT
let approvalWatcher: ApprovalWatcher | null = null
let tray: Tray | null = null
let quitting = false
let serverUrl = ''
let prefsFile = ''
let desktopPrefs: DesktopPrefs = defaultDesktopPrefs()
let saveBoundsTimer: NodeJS.Timeout | undefined
let pendingApprovalCount = 0
let popupDismissed = false

function desktopStrings() {
  const isZh = app.getLocale().toLowerCase().startsWith('zh')
  return isZh
    ? {
        showWindow: '显示主窗口',
        openInBrowser: '在浏览器中打开控制台',
        minimizeToTray: '关闭窗口时隐藏到托盘',
        approvalPopup: '后台收到审批时在桌面右下角弹出',
        launchAtLogin: '开机自动启动',
        restartServer: '重启本地服务',
        restartFailed: 'MCP Center 重启本地服务失败',
        quit: '退出 MCP Center',
        pickDirectory: '选择目录',
        startupFailed: 'MCP Center 启动失败',
        pendingTooltip: (n: number) => `MCP Center（${n} 项待审批）`,
        menuEdit: '编辑',
        menuView: '视图',
        menuWindow: '窗口',
        menuUndo: '撤销',
        menuRedo: '重做',
        menuCut: '剪切',
        menuCopy: '复制',
        menuPaste: '粘贴',
        menuSelectAll: '全选',
        menuReload: '重新加载',
        menuForceReload: '强制重新加载',
        menuToggleDevTools: '开发者工具',
        menuResetZoom: '实际大小',
        menuZoomIn: '放大',
        menuZoomOut: '缩小',
        menuFullscreen: '切换全屏',
        menuMinimize: '最小化',
        menuZoom: '缩放',
        menuClose: '关闭窗口',
        menuAbout: '关于 MCP Center',
        menuHide: '隐藏 MCP Center',
        menuHideOthers: '隐藏其他',
        menuShowAll: '显示全部',
        ctxCopyLink: '复制链接',
        ctxOpenLink: '在浏览器中打开'
      }
    : {
        showWindow: 'Show Window',
        openInBrowser: 'Open Console in Browser',
        minimizeToTray: 'Hide to Tray on Close',
        approvalPopup: 'Show Floating Approval Popup on Desktop',
        launchAtLogin: 'Launch at Login',
        restartServer: 'Restart Local Service',
        restartFailed: 'MCP Center failed to restart local service',
        quit: 'Quit MCP Center',
        pickDirectory: 'Select Directory',
        startupFailed: 'MCP Center failed to start',
        pendingTooltip: (n: number) => `MCP Center (${n} pending)`,
        menuEdit: 'Edit',
        menuView: 'View',
        menuWindow: 'Window',
        menuUndo: 'Undo',
        menuRedo: 'Redo',
        menuCut: 'Cut',
        menuCopy: 'Copy',
        menuPaste: 'Paste',
        menuSelectAll: 'Select All',
        menuReload: 'Reload',
        menuForceReload: 'Force Reload',
        menuToggleDevTools: 'Toggle Developer Tools',
        menuResetZoom: 'Actual Size',
        menuZoomIn: 'Zoom In',
        menuZoomOut: 'Zoom Out',
        menuFullscreen: 'Toggle Full Screen',
        menuMinimize: 'Minimize',
        menuZoom: 'Zoom',
        menuClose: 'Close Window',
        menuAbout: 'About MCP Center',
        menuHide: 'Hide MCP Center',
        menuHideOthers: 'Hide Others',
        menuShowAll: 'Show All',
        ctxCopyLink: 'Copy Link',
        ctxOpenLink: 'Open in Browser'
      }
}

function parseUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function isHttpUrl(parsed: URL | null): parsed is URL {
  return parsed !== null && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
}

function activeUiUrl(): string {
  return process.env.MCP_CENTER_ELECTRON_URL?.trim() || serverUrl
}

function getAllowedOrigin(fallbackUrl?: string): string | null {
  const currentUrl = activeUiUrl() || fallbackUrl
  return parseUrl(currentUrl)?.origin ?? null
}

function assertTrustedSender(event: Electron.IpcMainInvokeEvent): void {
  const allowedOrigin = getAllowedOrigin()
  const senderUrl = parseUrl(event.senderFrame?.url)
  if (!allowedOrigin || !senderUrl || senderUrl.origin !== allowedOrigin) {
    throw new Error('Unauthorized IPC origin')
  }
}

function isBoundsVisibleOnAnyDisplay(bounds: { x: number; y: number; width: number; height: number }): boolean {
  return screen.getAllDisplays().some(({ workArea }) => {
    const overlapX = Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x)
    const overlapY = Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y)
    return overlapX > 0 && overlapY > 0
  })
}

function supportsLaunchAtLogin(): boolean {
  return process.platform === 'darwin' || process.platform === 'win32'
}

function applyLoginItemSettings(enabled: boolean): void {
  if (!supportsLaunchAtLogin() || !app.isPackaged) return
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      openAsHidden: true,
      ...(process.platform === 'win32' ? { args: ['--hidden'] } : {})
    })
  } catch {
    // ignore OS login item errors
  }
}

function wasLaunchedHidden(): boolean {
  if (process.argv.includes('--hidden')) return true
  if (process.platform === 'darwin') {
    try {
      return Boolean(app.getLoginItemSettings().wasOpenedAsHidden)
    } catch {
      return false
    }
  }
  return false
}

function currentDesktopSettings() {
  return {
    minimizeToTray: desktopPrefs.minimizeToTray,
    launchAtLogin: desktopPrefs.launchAtLogin,
    approvalPopup: desktopPrefs.approvalPopup,
    supportsLaunchAtLogin: supportsLaunchAtLogin()
  }
}

async function probeControlServer(origin: string): Promise<boolean> {
  try {
    const res = await net.fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(800) })
    if (res.status !== 200) return false
    const data = (await res.json()) as { ok?: unknown } | null
    return data?.ok === true
  } catch {
    return false
  }
}

const serverManager = new DesktopServerManager({
  paths: resolveRuntimePaths({
    isPackaged: app.isPackaged,
    appDir,
    resourcesPath: process.resourcesPath
  }),
  probe: probeControlServer,
  launch: (entry, args, env) =>
    utilityProcess.fork(entry, args, {
      env,
      stdio: 'pipe',
      serviceName: 'mcp-center-server'
    }),
  onLog: (line) => {
    if (!app.isPackaged) process.stderr.write(`[server] ${line}\n`)
  }
})

function persistPrefs(): void {
  if (!prefsFile) return
  try {
    saveDesktopPrefs(prefsFile, desktopPrefs)
  } catch {
    // ignore preference write failures
  }
}

function updateDesktopPrefs(patch: {
  minimizeToTray?: boolean
  launchAtLogin?: boolean
  approvalPopup?: boolean
}): ReturnType<typeof currentDesktopSettings> {
  if (typeof patch.minimizeToTray === 'boolean') {
    desktopPrefs = { ...desktopPrefs, minimizeToTray: patch.minimizeToTray }
  }
  if (typeof patch.approvalPopup === 'boolean') {
    desktopPrefs = { ...desktopPrefs, approvalPopup: patch.approvalPopup }
    if (!patch.approvalPopup) hideApprovalPopup()
  }
  if (typeof patch.launchAtLogin === 'boolean' && supportsLaunchAtLogin()) {
    desktopPrefs = { ...desktopPrefs, launchAtLogin: patch.launchAtLogin }
    applyLoginItemSettings(patch.launchAtLogin)
  }
  persistPrefs()
  refreshTrayMenu()
  return currentDesktopSettings()
}

function scheduleSaveWindowBounds(win: BrowserWindow): void {
  if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer)
  saveBoundsTimer = setTimeout(() => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
    const bounds = win.getBounds()
    desktopPrefs = {
      ...desktopPrefs,
      windowBounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
    }
    persistPrefs()
  }, 300)
}

function resolveAppIcon(): Electron.NativeImage | undefined {
  const iconPath = path.join(appDir, 'build', 'icon.png')
  if (!fs.existsSync(iconPath)) return undefined
  const img = nativeImage.createFromPath(iconPath)
  return img.isEmpty() ? undefined : img
}

/**
 * 托盘图标：
 * - macOS 菜单栏优先加载 build/trayTemplate.png（Electron 自动识别同目录 @2x Retina 变体，
 *   并设为 template image 以自动适配明暗顶栏）；切勿使用 data:image/svg+xml，
 *   Electron 的 nativeImage.createFromDataURL 仅支持 PNG/JPEG，传 SVG 会返回空图导致托盘占位却不可见。
 * - Windows / Linux 直接使用彩色应用 Logo。
 */
function createTrayIcon(): Electron.NativeImage {
  if (process.platform === 'darwin') {
    const templatePath = path.join(appDir, 'build', 'trayTemplate.png')
    if (fs.existsSync(templatePath)) {
      const img = nativeImage.createFromPath(templatePath)
      if (!img.isEmpty()) {
        img.setTemplateImage(true)
        return img
      }
    }
    const appIcon = resolveAppIcon()
    if (appIcon) {
      const resized = appIcon.resize({ width: 18, height: 18, quality: 'best' })
      resized.setTemplateImage(true)
      return resized
    }
    return nativeImage.createEmpty()
  }

  const appIcon = resolveAppIcon()
  if (appIcon) return appIcon.resize({ width: 16, height: 16, quality: 'best' })
  return nativeImage.createEmpty()
}

function attachNavigationGuards(win: BrowserWindow, targetUrl: string): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(parseUrl(url))) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    const allowedOrigin = getAllowedOrigin(targetUrl)
    const parsed = parseUrl(url)
    if (!parsed || !allowedOrigin || parsed.origin !== allowedOrigin) {
      event.preventDefault()
      if (isHttpUrl(parsed)) {
        void shell.openExternal(url)
      }
    }
  })
}

function attachContextMenu(win: BrowserWindow): void {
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

    if (params.linkURL && isHttpUrl(parseUrl(params.linkURL))) {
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

function setupApplicationMenu(): void {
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
              {
                label: labels.quit,
                accelerator: 'Cmd+Q',
                click: () => {
                  quitting = true
                  app.quit()
                }
              }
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

function isMainWindowActive(): boolean {
  return Boolean(
    mainWindow &&
    !mainWindow.isDestroyed() &&
    mainWindow.isVisible() &&
    !mainWindow.isMinimized() &&
    mainWindow.isFocused()
  )
}

function positionApprovalPopup(win: BrowserWindow, height = approvalPopupHeight): void {
  const clampedHeight = Math.max(POPUP_MIN_HEIGHT, Math.min(POPUP_MAX_HEIGHT, Math.round(height)))
  approvalPopupHeight = clampedHeight
  const cursorPoint = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursorPoint) || screen.getPrimaryDisplay()
  const { x, y, width, height: areaHeight } = display.workArea
  const nextX = Math.max(x + POPUP_MARGIN, x + width - POPUP_WIDTH - POPUP_MARGIN)
  const nextY = Math.max(y + POPUP_MARGIN, y + areaHeight - clampedHeight - POPUP_MARGIN)
  win.setBounds({ x: nextX, y: nextY, width: POPUP_WIDTH, height: clampedHeight })
}

function buildApprovalPopupUrl(): string {
  const base = activeUiUrl()
  const parsed = parseUrl(base)
  if (!parsed) return base
  parsed.searchParams.set('overlay', 'approval')
  parsed.hash = ''
  return parsed.toString()
}

function ensureApprovalPopupWindow(): BrowserWindow | null {
  const targetUrl = buildApprovalPopupUrl()
  if (!targetUrl) return null
  if (approvalPopupWindow && !approvalPopupWindow.isDestroyed()) {
    return approvalPopupWindow
  }

  const popup = new BrowserWindow({
    width: POPUP_WIDTH,
    height: approvalPopupHeight,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  popup.setAlwaysOnTop(true, process.platform === 'darwin' ? 'floating' : 'pop-up-menu')
  if (process.platform === 'darwin') {
    popup.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }
  attachNavigationGuards(popup, targetUrl)
  attachContextMenu(popup)
  popup.on('closed', () => {
    if (approvalPopupWindow === popup) approvalPopupWindow = null
  })
  void popup.loadURL(targetUrl)
  approvalPopupWindow = popup
  return popup
}

function showApprovalPopup(): void {
  if (!desktopPrefs.approvalPopup || pendingApprovalCount <= 0 || isMainWindowActive()) return
  const popup = ensureApprovalPopupWindow()
  if (!popup) return
  positionApprovalPopup(popup, approvalPopupHeight)
  if (popup.webContents.isLoading()) {
    popup.once('ready-to-show', () => {
      if (!popup.isDestroyed() && pendingApprovalCount > 0 && !popupDismissed && !isMainWindowActive()) {
        positionApprovalPopup(popup, approvalPopupHeight)
        popup.showInactive()
      }
    })
  } else if (!popup.isVisible()) {
    popup.showInactive()
  }
}

function hideApprovalPopup(): void {
  if (approvalPopupWindow && !approvalPopupWindow.isDestroyed() && approvalPopupWindow.isVisible()) {
    approvalPopupWindow.hide()
  }
}

function updateApprovalIndicators(count: number, shouldBounce: boolean): void {
  pendingApprovalCount = count
  try {
    app.setBadgeCount(count)
  } catch {
    // ignore on platforms without badge support
  }
  if (process.platform === 'darwin') {
    app.dock?.setBadge(count > 0 ? String(count) : '')
    if (shouldBounce && !isMainWindowActive()) {
      app.dock?.bounce('informational')
    }
  }
  if (tray) {
    tray.setToolTip(count > 0 ? desktopStrings().pendingTooltip(count) : 'MCP Center')
  }
}

function handleApprovalChange(event: ApprovalChangeEvent): void {
  if (event.isNew) popupDismissed = false
  updateApprovalIndicators(event.count, event.isNew)

  if (event.count <= 0) {
    popupDismissed = false
    hideApprovalPopup()
    return
  }

  if (!popupDismissed && desktopPrefs.approvalPopup && !isMainWindowActive()) {
    showApprovalPopup()
  }
}

function startApprovalWatcher(origin: string): void {
  approvalWatcher?.stop()
  approvalWatcher = new ApprovalWatcher({
    origin,
    onChange: handleApprovalChange
  })
  approvalWatcher.start()
}

function showMainWindow(hash?: string): void {
  hideApprovalPopup()
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!serverUrl) return
    const target = activeUiUrl()
    const nextUrl = hash ? `${target.replace(/#.*$/, '')}#${hash}` : target
    mainWindow = createMainWindow(nextUrl)
    return
  }
  if (hash) {
    void mainWindow.webContents.executeJavaScript(`window.location.hash = ${JSON.stringify(hash)}`).catch(() => {})
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createMainWindow(targetUrl: string, options?: { startHidden?: boolean }): BrowserWindow {
  const bounds = desktopPrefs.windowBounds
  const width = bounds?.width ?? 1280
  const height = bounds?.height ?? 820
  const hasVisiblePosition =
    bounds?.x !== undefined &&
    bounds?.y !== undefined &&
    isBoundsVisibleOnAnyDisplay({ x: bounds.x, y: bounds.y, width, height })
  const appIcon = resolveAppIcon()
  const win = new BrowserWindow({
    width,
    height,
    ...(hasVisiblePosition ? { x: bounds.x, y: bounds.y } : {}),
    ...(appIcon ? { icon: appIcon } : {}),
    minWidth: 960,
    minHeight: 640,
    title: 'MCP Center',
    backgroundColor: '#f8fafc',
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  if (!options?.startHidden) {
    win.once('ready-to-show', () => win.show())
  }
  win.on('resize', () => scheduleSaveWindowBounds(win))
  win.on('move', () => scheduleSaveWindowBounds(win))
  win.on('focus', () => hideApprovalPopup())
  win.on('blur', () => {
    if (pendingApprovalCount > 0 && !popupDismissed && desktopPrefs.approvalPopup) {
      showApprovalPopup()
    }
  })

  attachNavigationGuards(win, targetUrl)
  attachContextMenu(win)

  win.on('close', (event) => {
    if (!quitting && desktopPrefs.minimizeToTray) {
      event.preventDefault()
      win.hide()
      if (pendingApprovalCount > 0 && !popupDismissed && desktopPrefs.approvalPopup) {
        showApprovalPopup()
      }
    }
  })

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })

  void win.loadURL(targetUrl)
  return win
}

function buildTrayMenu(): Electron.Menu {
  const labels = desktopStrings()
  return Menu.buildFromTemplate([
    { label: labels.showWindow, click: () => showMainWindow() },
    {
      label: labels.openInBrowser,
      click: () => {
        if (serverUrl) void shell.openExternal(serverUrl)
      }
    },
    { type: 'separator' },
    {
      label: labels.minimizeToTray,
      type: 'checkbox',
      checked: desktopPrefs.minimizeToTray,
      click: (item) => {
        updateDesktopPrefs({ minimizeToTray: item.checked })
      }
    },
    {
      label: labels.approvalPopup,
      type: 'checkbox',
      checked: desktopPrefs.approvalPopup,
      click: (item) => {
        updateDesktopPrefs({ approvalPopup: item.checked })
      }
    },
    ...(supportsLaunchAtLogin()
      ? [
          {
            label: labels.launchAtLogin,
            type: 'checkbox' as const,
            checked: desktopPrefs.launchAtLogin,
            click: (item: Electron.MenuItem) => {
              updateDesktopPrefs({ launchAtLogin: item.checked })
            }
          }
        ]
      : []),
    { type: 'separator' },
    {
      label: labels.restartServer,
      click: () => {
        void serverManager
          .restart()
          .then((url) => {
            serverUrl = url
            startApprovalWatcher(serverUrl)
            const nextUrl = activeUiUrl()
            if (mainWindow && !mainWindow.isDestroyed()) {
              void mainWindow.loadURL(nextUrl)
            }
            if (approvalPopupWindow && !approvalPopupWindow.isDestroyed()) {
              void approvalPopupWindow.loadURL(buildApprovalPopupUrl())
            }
          })
          .catch((err) => {
            const message = err instanceof Error ? err.message : String(err)
            dialog.showErrorBox(labels.restartFailed, message)
          })
      }
    },
    { type: 'separator' },
    {
      label: labels.quit,
      click: () => {
        quitting = true
        app.quit()
      }
    }
  ])
}

function refreshTrayMenu(): void {
  if (tray) tray.setContextMenu(buildTrayMenu())
}

function setupTray(): void {
  if (tray) return
  tray = new Tray(createTrayIcon())
  tray.setToolTip('MCP Center')
  tray.on('click', () => showMainWindow())
  tray.setContextMenu(buildTrayMenu())
}

function registerIpc(): void {
  ipcMain.handle('desktop:info', (event) => {
    assertTrustedSender(event)
    return {
      version: app.getVersion(),
      platform: process.platform,
      serverUrl
    }
  })
  ipcMain.handle('desktop:get-prefs', (event) => {
    assertTrustedSender(event)
    return currentDesktopSettings()
  })
  ipcMain.handle(
    'desktop:set-prefs',
    (event, patch: { minimizeToTray?: boolean; launchAtLogin?: boolean; approvalPopup?: boolean }) => {
      assertTrustedSender(event)
      if (!patch || typeof patch !== 'object') return currentDesktopSettings()
      return updateDesktopPrefs(patch)
    }
  )
  ipcMain.handle('desktop:open-external', (event, url: string) => {
    assertTrustedSender(event)
    const parsed = parseUrl(url)
    if (isHttpUrl(parsed)) {
      return shell.openExternal(url)
    }
    return undefined
  })
  ipcMain.handle('desktop:pick-directory', async (event, defaultPath?: string) => {
    assertTrustedSender(event)
    const options: Electron.OpenDialogOptions = {
      title: desktopStrings().pickDirectory,
      properties: ['openDirectory', 'createDirectory'],
      ...(typeof defaultPath === 'string' && defaultPath.trim() ? { defaultPath: defaultPath.trim() } : {})
    }
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })
  ipcMain.handle('desktop:open-approvals', (event) => {
    assertTrustedSender(event)
    showMainWindow('approvals')
  })
  ipcMain.handle('desktop:dismiss-approval-popup', (event) => {
    assertTrustedSender(event)
    popupDismissed = true
    hideApprovalPopup()
  })
  ipcMain.handle('desktop:resize-approval-popup', (event, height: number) => {
    assertTrustedSender(event)
    if (typeof height !== 'number' || !Number.isFinite(height)) return
    if (approvalPopupWindow && !approvalPopupWindow.isDestroyed()) {
      positionApprovalPopup(approvalPopupWindow, height)
    } else {
      approvalPopupHeight = Math.max(POPUP_MIN_HEIGHT, Math.min(POPUP_MAX_HEIGHT, Math.round(height)))
    }
  })
}

const singleLock = app.requestSingleInstanceLock()
if (!singleLock) {
  app.quit()
} else {
  app.on('second-instance', () => showMainWindow())

  app.on('before-quit', () => {
    quitting = true
    if (saveBoundsTimer) clearTimeout(saveBoundsTimer)
    approvalWatcher?.stop()
    approvalWatcher = null
    if (approvalPopupWindow && !approvalPopupWindow.isDestroyed()) {
      approvalPopupWindow.destroy()
      approvalPopupWindow = null
    }
  })

  app.on('will-quit', (event) => {
    if (!serverManager.owned) return
    event.preventDefault()
    void serverManager.stop().finally(() => {
      app.exit(0)
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !desktopPrefs.minimizeToTray) {
      quitting = true
      app.quit()
    }
  })

  app.on('activate', () => {
    showMainWindow()
  })

  void app.whenReady().then(async () => {
    if (process.platform === 'darwin' && !app.isPackaged) {
      const dockIcon = resolveAppIcon()
      if (dockIcon) app.dock?.setIcon(dockIcon)
    }
    prefsFile = path.join(app.getPath('userData'), 'desktop-prefs.json')
    desktopPrefs = loadDesktopPrefs(prefsFile)
    applyLoginItemSettings(desktopPrefs.launchAtLogin)
    setupApplicationMenu()
    registerIpc()
    try {
      serverUrl = await serverManager.ensureStarted()
      mainWindow = createMainWindow(activeUiUrl(), { startHidden: wasLaunchedHidden() })
      setupTray()
      startApprovalWatcher(serverUrl)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      dialog.showErrorBox(desktopStrings().startupFailed, message)
      quitting = true
      app.quit()
    }
  })
}
