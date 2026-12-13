import fs from 'node:fs'
import path from 'node:path'

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
}

export interface DesktopPrefs {
  windowBounds?: WindowBounds
  minimizeToTray: boolean
  launchAtLogin: boolean
  approvalPopup: boolean
}

const MIN_WIDTH = 960
const MIN_HEIGHT = 640
const DEFAULT_WIDTH = 1280
const DEFAULT_HEIGHT = 820

function finiteInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined
}

export function defaultDesktopPrefs(): DesktopPrefs {
  return {
    minimizeToTray: true,
    launchAtLogin: false,
    approvalPopup: true
  }
}

export function normalizeDesktopPrefs(input: unknown): DesktopPrefs {
  const defaults = defaultDesktopPrefs()
  if (!input || typeof input !== 'object') return defaults
  const raw = input as Partial<DesktopPrefs>

  let windowBounds: WindowBounds | undefined
  if (raw.windowBounds && typeof raw.windowBounds === 'object') {
    const width = Math.max(MIN_WIDTH, finiteInt(raw.windowBounds.width) ?? DEFAULT_WIDTH)
    const height = Math.max(MIN_HEIGHT, finiteInt(raw.windowBounds.height) ?? DEFAULT_HEIGHT)
    const x = finiteInt(raw.windowBounds.x)
    const y = finiteInt(raw.windowBounds.y)
    windowBounds = { width, height, ...(x !== undefined && y !== undefined ? { x, y } : {}) }
  }

  return {
    windowBounds,
    minimizeToTray: typeof raw.minimizeToTray === 'boolean' ? raw.minimizeToTray : defaults.minimizeToTray,
    launchAtLogin: typeof raw.launchAtLogin === 'boolean' ? raw.launchAtLogin : defaults.launchAtLogin,
    approvalPopup: typeof raw.approvalPopup === 'boolean' ? raw.approvalPopup : defaults.approvalPopup
  }
}

export function loadDesktopPrefs(filePath: string): DesktopPrefs {
  if (!fs.existsSync(filePath)) return defaultDesktopPrefs()
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
    return normalizeDesktopPrefs(parsed)
  } catch {
    return defaultDesktopPrefs()
  }
}

export function saveDesktopPrefs(filePath: string, prefs: DesktopPrefs): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(prefs, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, filePath)
}
