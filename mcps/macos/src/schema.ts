import { z } from 'zod'
import {
  macosClipboardRead,
  macosClipboardWrite,
  macosNotify,
  macosSay,
  macosShortcutsList,
  macosShortcutsRun
} from './modules/desktop.js'
import { macosDocConvert, macosImageConvert, macosImageInfo, macosQuicklookThumbnail } from './modules/media.js'
import {
  macosAppOpen,
  macosAppsList,
  macosScreenshot,
  macosSetAppearance,
  macosSetVolume,
  macosSystemStatus,
  macosWindowsList
} from './modules/system.js'
import { macosDetectBarcodes, macosDetectLanguage, macosOcrImage, macosOcrPdf } from './modules/vision.js'
import {
  macosBrowserOpen,
  macosBrowserTabs,
  macosFileMetadata,
  macosFinderReveal,
  macosFinderSelection,
  macosSpotlightSearch
} from './modules/workspace.js'

// -------------------- Vision OCR / PDFKit / NaturalLanguage --------------------

export const macosOcrImageSchema = {
  name: 'macos_ocr_image',
  description: '使用 macOS 原生 Apple Vision 框架对图片进行离线文字识别（支持本地路径或 Base64，多语言）',
  operation: 'read',
  shape: {
    file: z.string().min(1).optional().describe('本地图片路径（与 base64 二选一；PNG / JPG / HEIC / TIFF 等）'),
    base64: z
      .string()
      .min(1)
      .optional()
      .describe('图片 Base64 内容（支持纯 Base64 或 data:image/...;base64,...，与 file 二选一）'),
    mimeType: z
      .string()
      .min(1)
      .optional()
      .describe('可选图片 MIME 类型（如 image/png、image/jpeg），传入纯 Base64 时辅助识别格式'),
    languages: z
      .array(z.string().min(1))
      .optional()
      .describe('识别语言列表，默认 ["zh-Hans","zh-Hant","en-US","ja-JP"]'),
    level: z.enum(['accurate', 'fast']).optional().describe('识别精度模式，默认 accurate'),
    includeBoxes: z.boolean().optional().describe('是否返回每行文本的归一化坐标框与置信度')
  }
} as const

export const macosOcrPdfSchema = {
  name: 'macos_ocr_pdf',
  description: '使用 PDFKit + Vision 提取 PDF 文本或对扫描版 PDF 进行离线逐页 OCR（支持路径或 Base64，单次最多 20 页）',
  operation: 'read',
  shape: {
    file: z.string().min(1).optional().describe('本地 PDF 文件路径（与 base64 二选一）'),
    base64: z
      .string()
      .min(1)
      .optional()
      .describe('PDF 文件 Base64 内容（支持纯 Base64 或 data:application/pdf;base64,...，与 file 二选一）'),
    mimeType: z.string().min(1).optional().describe('可选 MIME 类型，默认 application/pdf'),
    mode: z
      .enum(['auto', 'text', 'ocr'])
      .optional()
      .describe('auto（有文本直接提取，无文本自动 OCR，默认）、text、ocr'),
    startPage: z.number().int().min(1).optional().describe('起始页码（从 1 开始），默认 1'),
    endPage: z.number().int().min(1).optional().describe('结束页码（单次最多 20 页）'),
    languages: z.array(z.string().min(1)).optional().describe('OCR 识别语言列表'),
    scale: z.number().min(1).max(4).optional().describe('扫描页渲染倍率，默认 2.0')
  }
} as const

export const macosDetectBarcodesSchema = {
  name: 'macos_detect_barcodes',
  description: '使用 macOS 原生 Vision 框架识别图片中的二维码与条形码内容（支持本地路径或 Base64）',
  operation: 'read',
  shape: {
    file: z.string().min(1).optional().describe('本地图片文件路径（与 base64 二选一）'),
    base64: z
      .string()
      .min(1)
      .optional()
      .describe('图片 Base64 内容（支持纯 Base64 或 data:image/...;base64,...，与 file 二选一）'),
    mimeType: z.string().min(1).optional().describe('可选图片 MIME 类型')
  }
} as const

export const macosDetectLanguageSchema = {
  name: 'macos_detect_language',
  description: '使用 macOS NaturalLanguage 框架纯离线识别文本语种与置信度',
  operation: 'read',
  shape: {
    text: z.string().min(1).describe('待检测文本'),
    maxHypotheses: z.number().int().min(1).max(10).optional().describe('返回候选语种数量，默认 3')
  }
} as const

// -------------------- 剪贴板 / 通知 / 语音 / 快捷指令 --------------------

export const macosClipboardReadSchema = {
  name: 'macos_clipboard_read',
  description: '读取 macOS 系统剪贴板当前纯文本内容',
  operation: 'read',
  shape: {}
} as const

export const macosClipboardWriteSchema = {
  name: 'macos_clipboard_write',
  description: '将文本写入 macOS 系统剪贴板',
  operation: 'write',
  shape: {
    text: z.string().describe('要写入剪贴板的文本')
  }
} as const

export const macosNotifySchema = {
  name: 'macos_notify',
  description: '发送 macOS 系统桌面通知',
  operation: 'write',
  shape: {
    message: z.string().min(1).describe('通知正文'),
    title: z.string().optional().describe('通知标题'),
    subtitle: z.string().optional().describe('通知副标题'),
    sound: z.string().optional().describe('提示音名称（如 Glass / Ping / Hero）')
  }
} as const

export const macosSaySchema = {
  name: 'macos_say',
  description: '使用 macOS 系统语音合成（say）朗读文本',
  operation: 'execute',
  shape: {
    text: z.string().min(1).describe('要朗读的文本'),
    voice: z.string().optional().describe('语音名称（如 Tingting / Samantha）'),
    rate: z.number().int().min(80).max(400).optional().describe('语速（词/分钟）')
  }
} as const

export const macosShortcutsListSchema = {
  name: 'macos_shortcuts_list',
  description: '列出本机 Apple 快捷指令（Shortcuts）名称列表',
  operation: 'read',
  shape: {
    folder: z.string().optional().describe('可选筛选文件夹名')
  }
} as const

export const macosShortcutsRunSchema = {
  name: 'macos_shortcuts_run',
  description: '运行指定名称的 Apple 快捷指令，支持传入文本并获取输出结果',
  operation: 'execute',
  shape: {
    name: z.string().min(1).describe('快捷指令名称'),
    inputText: z.string().optional().describe('可选标准输入文本')
  }
} as const

// -------------------- Finder / Spotlight / 浏览器 --------------------

export const macosFinderSelectionSchema = {
  name: 'macos_finder_selection',
  description: '获取访达（Finder）当前选中的文件或目录路径列表',
  operation: 'read',
  shape: {}
} as const

export const macosFinderRevealSchema = {
  name: 'macos_finder_reveal',
  description: '在访达（Finder）中定位并高亮显示指定文件或目录',
  operation: 'execute',
  shape: {
    path: z.string().min(1).describe('文件或目录路径')
  }
} as const

export const macosSpotlightSearchSchema = {
  name: 'macos_spotlight_search',
  description: '使用 macOS Spotlight（mdfind）检索本地文件（支持文件名、全文或元数据语法）',
  operation: 'read',
  shape: {
    query: z.string().min(1).describe('搜索关键词或 mdfind 元数据表达式'),
    dir: z.string().optional().describe('限定搜索目录'),
    nameOnly: z.boolean().optional().describe('是否仅匹配文件名（-name），默认 false'),
    limit: z.number().int().min(1).max(200).optional().describe('返回条数上限，默认 30')
  }
} as const

export const macosFileMetadataSchema = {
  name: 'macos_file_metadata',
  description: '使用 mdls 读取文件的 macOS Spotlight 元数据（如拍摄参数、来源 URL、尺寸、作者等）',
  operation: 'read',
  shape: {
    file: z.string().min(1).describe('文件路径'),
    keys: z.array(z.string().min(1)).optional().describe('可选指定元数据键列表，不传则返回全部非空属性')
  }
} as const

export const macosBrowserTabsSchema = {
  name: 'macos_browser_tabs',
  description: '读取 macOS 浏览器当前打开的全部标签页标题与 URL',
  operation: 'read',
  shape: {
    browser: z
      .enum(['Google Chrome', 'Safari', 'Arc', 'Microsoft Edge', 'Brave Browser'])
      .optional()
      .describe('目标浏览器，默认 Google Chrome')
  }
} as const

export const macosBrowserOpenSchema = {
  name: 'macos_browser_open',
  description: '在默认浏览器或指定浏览器中打开网页 URL',
  operation: 'execute',
  shape: {
    url: z.string().min(1).describe('要打开的 URL'),
    browser: z.string().optional().describe('可选指定浏览器名称（如 Safari / Google Chrome / Arc）')
  }
} as const

// -------------------- 原生图片与文档转换 --------------------

export const macosImageInfoSchema = {
  name: 'macos_image_info',
  description: '使用 sips 读取图片尺寸、格式、色彩空间与 DPI 信息（支持本地路径或 Base64）',
  operation: 'read',
  shape: {
    file: z.string().min(1).optional().describe('本地图片文件路径（与 base64 二选一）'),
    base64: z.string().min(1).optional().describe('图片 Base64 内容（支持纯 Base64 或 Data URI，与 file 二选一）'),
    mimeType: z.string().min(1).optional().describe('可选图片 MIME 类型')
  }
} as const

export const macosImageConvertSchema = {
  name: 'macos_image_convert',
  description: '使用 macOS 原生 sips 进行图片格式转换（HEIC/PNG/JPEG/TIFF/GIF/BMP）与缩放（支持路径或 Base64）',
  operation: 'write',
  shape: {
    file: z.string().min(1).optional().describe('源图片本地路径（与 base64 二选一）'),
    base64: z.string().min(1).optional().describe('源图片 Base64 内容（支持纯 Base64 或 Data URI，与 file 二选一）'),
    mimeType: z.string().min(1).optional().describe('可选源图片 MIME 类型'),
    format: z.enum(['png', 'jpeg', 'heic', 'tiff', 'gif', 'bmp']).describe('目标格式'),
    dest: z
      .string()
      .optional()
      .describe('输出路径；传 file 时默认同目录替换后缀，传 base64 且不填 dest 时直接返回 Base64'),
    maxDimension: z.number().int().min(16).max(16384).optional().describe('等比缩放最大边长（像素）'),
    width: z.number().int().min(16).max(16384).optional().describe('目标宽度（像素）'),
    height: z.number().int().min(16).max(16384).optional().describe('目标高度（像素）'),
    quality: z.number().int().min(1).max(100).optional().describe('JPEG/HEIC 压缩质量（1-100）'),
    returnBase64: z.boolean().optional().describe('是否在结果中返回转换后的 base64 与 dataUri')
  }
} as const

export const macosDocConvertSchema = {
  name: 'macos_doc_convert',
  description: '使用 macOS 原生 textutil 离线转换文档格式（txt / html / rtf / doc / docx / odt / webarchive）',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('源文档路径'),
    format: z.enum(['txt', 'html', 'rtf', 'rtfd', 'doc', 'docx', 'wordml', 'odt', 'webarchive']).describe('目标格式'),
    dest: z.string().optional().describe('输出路径，默认同目录同名替换后缀')
  }
} as const

export const macosQuicklookThumbnailSchema = {
  name: 'macos_quicklook_thumbnail',
  description: '使用 QuickLook（qlmanage）为任意本地文件生成 PNG 缩略图预览',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('源文件路径'),
    outputDir: z.string().optional().describe('缩略图输出目录，默认源文件所在目录'),
    size: z.number().int().min(64).max(2048).optional().describe('缩略图尺寸（像素），默认 512')
  }
} as const

// -------------------- 截屏 / 窗口 / 应用 / 系统状态 --------------------

export const macosScreenshotSchema = {
  name: 'macos_screenshot',
  description: '静默截取 macOS 屏幕并保存为 PNG（需屏幕录制权限），可选顺带执行 Vision OCR 或返回 Base64',
  operation: 'write',
  shape: {
    dest: z.string().optional().describe('保存路径，默认保存到系统临时目录'),
    display: z.number().int().min(1).max(8).optional().describe('指定显示器编号（1 为主屏）'),
    ocr: z.boolean().optional().describe('截屏后是否立即执行 Vision OCR 并返回识别文本'),
    languages: z.array(z.string().min(1)).optional().describe('启用 ocr 时的识别语言列表'),
    returnBase64: z.boolean().optional().describe('是否在结果中返回截屏 PNG 的 base64 与 dataUri')
  }
} as const

export const macosAppsListSchema = {
  name: 'macos_apps_list',
  description: '列出当前正在运行的 macOS 前台应用及当前活跃应用',
  operation: 'read',
  shape: {}
} as const

export const macosAppOpenSchema = {
  name: 'macos_app_open',
  description: '启动或激活指定的 macOS 应用，可选同时打开目标文件或路径',
  operation: 'execute',
  shape: {
    app: z.string().min(1).describe('应用名称（如 Safari / Finder / Visual Studio Code）'),
    target: z.string().optional().describe('可选要打开的文件或目录路径')
  }
} as const

export const macosWindowsListSchema = {
  name: 'macos_windows_list',
  description: '列出当前打开窗口所属应用、标题、位置与尺寸（需辅助功能权限）',
  operation: 'read',
  shape: {
    app: z.string().optional().describe('可选仅查询指定应用的窗口')
  }
} as const

export const macosSystemStatusSchema = {
  name: 'macos_system_status',
  description: '查看 macOS 版本、电池电量与电源状态、系统音量/静音及深浅色模式',
  operation: 'read',
  shape: {}
} as const

export const macosSetVolumeSchema = {
  name: 'macos_set_volume',
  description: '设置 macOS 系统输出音量（0-100）或静音状态',
  operation: 'write',
  shape: {
    volume: z.number().int().min(0).max(100).optional().describe('输出音量 0-100'),
    muted: z.boolean().optional().describe('是否静音')
  }
} as const

export const macosSetAppearanceSchema = {
  name: 'macos_set_appearance',
  description: '切换 macOS 外观模式（深色 / 浅色 / 切换）',
  operation: 'write',
  shape: {
    mode: z.enum(['dark', 'light', 'toggle']).describe('dark（深色）、light（浅色）或 toggle（切换）')
  }
} as const

export const macosToolsSchema = [
  macosOcrImageSchema,
  macosOcrPdfSchema,
  macosDetectBarcodesSchema,
  macosDetectLanguageSchema,
  macosClipboardReadSchema,
  macosClipboardWriteSchema,
  macosNotifySchema,
  macosSaySchema,
  macosShortcutsListSchema,
  macosShortcutsRunSchema,
  macosFinderSelectionSchema,
  macosFinderRevealSchema,
  macosSpotlightSearchSchema,
  macosFileMetadataSchema,
  macosBrowserTabsSchema,
  macosBrowserOpenSchema,
  macosImageInfoSchema,
  macosImageConvertSchema,
  macosDocConvertSchema,
  macosQuicklookThumbnailSchema,
  macosScreenshotSchema,
  macosAppsListSchema,
  macosAppOpenSchema,
  macosWindowsListSchema,
  macosSystemStatusSchema,
  macosSetVolumeSchema,
  macosSetAppearanceSchema
] as const

export const macosToolMap = {
  macos_ocr_image: { schema: macosOcrImageSchema, handler: macosOcrImage },
  macos_ocr_pdf: { schema: macosOcrPdfSchema, handler: macosOcrPdf },
  macos_detect_barcodes: { schema: macosDetectBarcodesSchema, handler: macosDetectBarcodes },
  macos_detect_language: { schema: macosDetectLanguageSchema, handler: macosDetectLanguage },
  macos_clipboard_read: { schema: macosClipboardReadSchema, handler: macosClipboardRead },
  macos_clipboard_write: { schema: macosClipboardWriteSchema, handler: macosClipboardWrite },
  macos_notify: { schema: macosNotifySchema, handler: macosNotify },
  macos_say: { schema: macosSaySchema, handler: macosSay },
  macos_shortcuts_list: { schema: macosShortcutsListSchema, handler: macosShortcutsList },
  macos_shortcuts_run: { schema: macosShortcutsRunSchema, handler: macosShortcutsRun },
  macos_finder_selection: { schema: macosFinderSelectionSchema, handler: macosFinderSelection },
  macos_finder_reveal: { schema: macosFinderRevealSchema, handler: macosFinderReveal },
  macos_spotlight_search: { schema: macosSpotlightSearchSchema, handler: macosSpotlightSearch },
  macos_file_metadata: { schema: macosFileMetadataSchema, handler: macosFileMetadata },
  macos_browser_tabs: { schema: macosBrowserTabsSchema, handler: macosBrowserTabs },
  macos_browser_open: { schema: macosBrowserOpenSchema, handler: macosBrowserOpen },
  macos_image_info: { schema: macosImageInfoSchema, handler: macosImageInfo },
  macos_image_convert: { schema: macosImageConvertSchema, handler: macosImageConvert },
  macos_doc_convert: { schema: macosDocConvertSchema, handler: macosDocConvert },
  macos_quicklook_thumbnail: { schema: macosQuicklookThumbnailSchema, handler: macosQuicklookThumbnail },
  macos_screenshot: { schema: macosScreenshotSchema, handler: macosScreenshot },
  macos_apps_list: { schema: macosAppsListSchema, handler: macosAppsList },
  macos_app_open: { schema: macosAppOpenSchema, handler: macosAppOpen },
  macos_windows_list: { schema: macosWindowsListSchema, handler: macosWindowsList },
  macos_system_status: { schema: macosSystemStatusSchema, handler: macosSystemStatus },
  macos_set_volume: { schema: macosSetVolumeSchema, handler: macosSetVolume },
  macos_set_appearance: { schema: macosSetAppearanceSchema, handler: macosSetAppearance }
} as const

export const toolsSchema = macosToolsSchema
export const toolMap = macosToolMap
