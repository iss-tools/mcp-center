/** MCP 原生图片内容块载体（在内置适配器中提取为 image content block） */
export interface McpImagePayload {
  data: string
  mimeType: string
}

export interface MacOsOcrBox {
  x: number
  y: number
  width: number
  height: number
}

export interface MacOsOcrBlock {
  text: string
  confidence: number
  box: MacOsOcrBox
}

export interface MacOsOcrImageResult {
  path?: string
  source?: 'base64'
  text: string
  lineCount: number
  blocks?: MacOsOcrBlock[]
}

export interface MacOsOcrLanguagesResult {
  level: 'accurate' | 'fast'
  count: number
  languages: string[]
}

export interface MacOsOcrPdfPage {
  page: number
  method: 'text' | 'ocr'
  text: string
}

export interface MacOsOcrPdfResult {
  path?: string
  source?: 'base64'
  totalPages: number
  processedRange: { startPage: number; endPage: number }
  pages: MacOsOcrPdfPage[]
}

export interface MacOsBarcodeItem {
  symbology: string
  payload: string
  confidence: number
}

export interface MacOsDetectBarcodesResult {
  path?: string
  source?: 'base64'
  count: number
  barcodes: MacOsBarcodeItem[]
}

export interface MacOsLanguageHypothesis {
  language: string
  confidence: number
}

export interface MacOsDetectLanguageResult {
  dominantLanguage: string | null
  hypotheses: MacOsLanguageHypothesis[]
}

export interface MacOsClipboardReadResult {
  text: string
  length: number
}

export interface MacOsClipboardWriteResult {
  written: boolean
  length: number
}

export interface MacOsClipboardReadImageResult {
  hasImage: boolean
  message?: string
  width?: number
  height?: number
  ocr?: MacOsOcrImageResult
  mimeType?: string
  base64?: string
  dataUri?: string
  byteLength?: number
  __mcpImage?: McpImagePayload
}

export interface MacOsClipboardWriteImageResult {
  written: boolean
  source: 'file' | 'base64'
  width: number
  height: number
}

export interface MacOsNotifyResult {
  sent: boolean
  title: string | null
  message: string
}

export interface MacOsSoundInfo {
  name: string
  path: string
  source: 'system' | 'user'
}

export interface MacOsSoundsListResult {
  count: number
  sounds: MacOsSoundInfo[]
}

export interface MacOsSayResult {
  spoken: boolean
  length: number
}

export interface MacOsSayVoice {
  name: string
  locale: string
  sample: string
}

export interface MacOsSayVoicesResult {
  count: number
  voices: MacOsSayVoice[]
}

export interface MacOsShortcutsListResult {
  count: number
  shortcuts: string[]
}

export interface MacOsShortcutsRunResult {
  name: string
  output: string
}

export interface MacOsFinderSelectionResult {
  count: number
  paths: string[]
}

export interface MacOsFinderCurrentFolderResult {
  hasWindow: boolean
  path: string | null
}

export interface MacOsFinderRevealResult {
  revealed: boolean
  path: string
}

export interface MacOsSpotlightFile {
  path: string
  name: string
  size?: number
  modified?: string
}

export interface MacOsSpotlightSearchResult {
  total: number
  count: number
  files: MacOsSpotlightFile[]
}

export interface MacOsFileMetadataResult {
  path: string
  metadata: Record<string, string>
}

export interface MacOsBrowserTab {
  windowIndex: number
  tabIndex: number
  title: string
  url: string
  active: boolean
}

export interface MacOsBrowserTabsResult {
  browser: string
  count: number
  tabs: MacOsBrowserTab[]
}

export interface MacOsBrowserOpenResult {
  opened: boolean
  url: string
  browser: string
}

export interface MacOsBrowserActivateTabResult {
  activated: boolean
  browser: string
  windowIndex: number
  tabIndex: number
  title: string
  url: string
}

export interface MacOsBrowserCloseTabResult {
  closed: boolean
  browser: string
  windowIndex: number
  tabIndex: number
  title: string
  url: string
}

export interface MacOsImageInfoResult {
  path?: string
  source?: 'base64'
  info: Record<string, string | number>
}

export interface MacOsImageConvertResult {
  source: string
  output: string | null
  format: string
  mimeType?: string
  base64?: string
  dataUri?: string
  byteLength?: number
  __mcpImage?: McpImagePayload
}

export interface MacOsDocConvertResult {
  source: string
  output: string
  format: string
}

export interface MacOsQuicklookThumbnailResult {
  source: string
  thumbnail: string
  exists: boolean
  __mcpImage?: McpImagePayload
}

export interface MacOsScreenshotResult {
  path: string | null
  ocr?: MacOsOcrImageResult
  mimeType?: string
  base64?: string
  dataUri?: string
  byteLength?: number
  __mcpImage?: McpImagePayload
}

export interface MacOsDisplayRect {
  x: number
  y: number
  width: number
  height: number
}

export interface MacOsDisplayInfo {
  index: number
  name: string
  isMain: boolean
  scale: number
  frame: MacOsDisplayRect
  visibleFrame: MacOsDisplayRect
}

export interface MacOsDisplaysListResult {
  count: number
  displays: MacOsDisplayInfo[]
}

export interface MacOsAppInfo {
  name: string
  bundleId: string
  frontmost: boolean
  visible: boolean
}

export interface MacOsAppsListResult {
  count: number
  apps: MacOsAppInfo[]
}

export interface MacOsInstalledAppInfo {
  name: string
  path: string
}

export interface MacOsAppsInstalledResult {
  total: number
  count: number
  apps: MacOsInstalledAppInfo[]
}

export interface MacOsAppOpenResult {
  opened: boolean
  app: string
  target: string | null
}

export interface MacOsAppQuitResult {
  quit: boolean
  app: string
  wasRunning: boolean
}

export interface MacOsWindowInfo {
  app: string
  title: string
  x: number
  y: number
  width: number
  height: number
}

export interface MacOsWindowsListResult {
  count: number
  windows: MacOsWindowInfo[]
}

export interface MacOsWindowManageResult {
  app: string
  title: string
  action: 'focus' | 'move_resize' | 'tile_left' | 'tile_right' | 'maximize' | 'center' | 'minimize'
  x: number
  y: number
  width: number
  height: number
}

export interface MacOsSystemStatusResult {
  os: Record<string, string>
  battery: string
  outputVolume?: number
  outputMuted?: boolean
  darkMode?: boolean
}

export interface MacOsSetVolumeResult {
  updated: boolean
  volume: number | null
  muted: boolean | null
}

export interface MacOsSetAppearanceResult {
  darkMode: boolean
}
