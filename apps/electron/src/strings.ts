import { app } from 'electron'

export interface DesktopStrings {
  showWindow: string
  openInBrowser: string
  minimizeToTray: string
  approvalPopup: string
  launchAtLogin: string
  restartServer: string
  restartFailed: string
  quit: string
  pickDirectory: string
  startupFailed: string
  pendingTooltip: (n: number) => string
  menuEdit: string
  menuView: string
  menuWindow: string
  menuUndo: string
  menuRedo: string
  menuCut: string
  menuCopy: string
  menuPaste: string
  menuSelectAll: string
  menuReload: string
  menuForceReload: string
  menuToggleDevTools: string
  menuResetZoom: string
  menuZoomIn: string
  menuZoomOut: string
  menuFullscreen: string
  menuMinimize: string
  menuZoom: string
  menuClose: string
  menuAbout: string
  menuHide: string
  menuHideOthers: string
  menuShowAll: string
  ctxCopyLink: string
  ctxOpenLink: string
}

export function desktopStrings(): DesktopStrings {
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
