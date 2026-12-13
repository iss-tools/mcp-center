import { contextBridge, ipcRenderer } from 'electron'

export interface DesktopSettingsState {
  minimizeToTray: boolean
  launchAtLogin: boolean
  approvalPopup: boolean
  supportsLaunchAtLogin: boolean
}

export interface DesktopSettingsPatch {
  minimizeToTray?: boolean
  launchAtLogin?: boolean
  approvalPopup?: boolean
}

export interface DesktopBridge {
  isElectron: true
  platform: NodeJS.Platform
  getInfo: () => Promise<{ version: string; platform: NodeJS.Platform; serverUrl: string }>
  getPrefs: () => Promise<DesktopSettingsState>
  setPrefs: (patch: DesktopSettingsPatch) => Promise<DesktopSettingsState>
  openExternal: (url: string) => Promise<void>
  pickDirectory: (defaultPath?: string) => Promise<string | null>
  openApprovals: () => Promise<void>
  dismissApprovalPopup: () => Promise<void>
  resizeApprovalPopup: (height: number) => Promise<void>
}

const api: DesktopBridge = {
  isElectron: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('desktop:info'),
  getPrefs: () => ipcRenderer.invoke('desktop:get-prefs'),
  setPrefs: (patch) => ipcRenderer.invoke('desktop:set-prefs', patch),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  pickDirectory: (defaultPath) => ipcRenderer.invoke('desktop:pick-directory', defaultPath),
  openApprovals: () => ipcRenderer.invoke('desktop:open-approvals'),
  dismissApprovalPopup: () => ipcRenderer.invoke('desktop:dismiss-approval-popup'),
  resizeApprovalPopup: (height) => ipcRenderer.invoke('desktop:resize-approval-popup', height)
}

contextBridge.exposeInMainWorld('mcpCenterDesktop', api)
