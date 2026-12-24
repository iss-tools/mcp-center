;(() => {
  if (window.mcpCenterDesktop) return
  const invoke = (cmd, args) => {
    const core = window.__TAURI__ && window.__TAURI__.core
    if (!core || typeof core.invoke !== 'function') {
      return Promise.reject(new Error('Tauri IPC bridge is unavailable'))
    }
    return core.invoke(cmd, args)
  }

  const ua = navigator.userAgent || ''
  const platform = ua.includes('Mac') ? 'darwin' : ua.includes('Win') ? 'win32' : 'linux'

  window.mcpCenterDesktop = {
    isDesktop: true,
    isTauri: true,
    platform,
    getInfo: () => invoke('desktop_info'),
    getPrefs: () => invoke('desktop_get_prefs'),
    setPrefs: (patch) => invoke('desktop_set_prefs', { patch }),
    openExternal: (url) => invoke('desktop_open_external', { url }),
    pickDirectory: (defaultPath) => invoke('desktop_pick_directory', { defaultPath: defaultPath ?? null }),
    pickFile: (options) =>
      invoke('desktop_pick_file', {
        defaultPath: options?.defaultPath ?? null,
        extensions: options?.extensions ?? null
      }),
    openApprovals: () => invoke('desktop_open_approvals'),
    dismissApprovalPopup: () => invoke('desktop_dismiss_approval_popup'),
    resizeApprovalPopup: (height) => invoke('desktop_resize_approval_popup', { height })
  }
})()
