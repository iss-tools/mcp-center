import { z } from 'zod'
import {
  macosClipboardRead,
  macosClipboardReadImage,
  macosClipboardWrite,
  macosClipboardWriteImage,
  macosNotify,
  macosSay,
  macosSayVoices,
  macosShortcutsList,
  macosShortcutsRun,
  macosSoundsList
} from './modules/desktop.js'
import { macosDocConvert, macosImageConvert, macosImageInfo, macosQuicklookThumbnail } from './modules/media.js'
import {
  macosAppOpen,
  macosAppQuit,
  macosAppsInstalled,
  macosAppsList,
  macosDisplaysList,
  macosScreenshot,
  macosSetAppearance,
  macosSetVolume,
  macosSystemStatus,
  macosWindowManage,
  macosWindowsList
} from './modules/system.js'
import {
  macosDetectBarcodes,
  macosDetectLanguage,
  macosOcrImage,
  macosOcrLanguages,
  macosOcrPdf
} from './modules/vision.js'
import {
  macosBrowserActivateTab,
  macosBrowserCloseTab,
  macosBrowserOpen,
  macosBrowserTabs,
  macosFileMetadata,
  macosFinderCurrentFolder,
  macosFinderReveal,
  macosFinderSelection,
  macosSpotlightSearch
} from './modules/workspace.js'

// -------------------- 公共输出结构片段 --------------------

const supportedBrowserEnum = z.enum(['Google Chrome', 'Safari', 'Arc', 'Microsoft Edge', 'Brave Browser'])

const ocrBlockOutputSchema = z.object({
  text: z.string(),
  confidence: z.number(),
  box: z.object({
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number()
  })
})

const ocrImageOutputSchema = z.object({
  path: z.string().optional(),
  source: z.literal('base64').optional(),
  text: z.string(),
  lineCount: z.number().int(),
  blocks: z.array(ocrBlockOutputSchema).optional()
})

const displayRectOutputSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number()
})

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
      .describe('识别语言列表，默认 ["zh-Hans","zh-Hant","en-US","ja-JP"]（可用 macos_ocr_languages 查询）'),
    level: z.enum(['accurate', 'fast']).optional().describe('识别精度模式，默认 accurate'),
    includeBoxes: z.boolean().optional().describe('是否返回每行文本的归一化坐标框与置信度')
  },
  outputShape: ocrImageOutputSchema.shape
} as const

export const macosOcrLanguagesSchema = {
  name: 'macos_ocr_languages',
  description: '查询当前 macOS Apple Vision 框架支持的 OCR 识别语言代码列表',
  operation: 'read',
  shape: {
    level: z.enum(['accurate', 'fast']).optional().describe('识别精度模式，默认 accurate')
  },
  outputShape: {
    level: z.enum(['accurate', 'fast']),
    count: z.number().int(),
    languages: z.array(z.string())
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
  },
  outputShape: {
    path: z.string().optional(),
    source: z.literal('base64').optional(),
    totalPages: z.number().int(),
    processedRange: z.object({
      startPage: z.number().int(),
      endPage: z.number().int()
    }),
    pages: z.array(
      z.object({
        page: z.number().int(),
        method: z.enum(['text', 'ocr']),
        text: z.string()
      })
    )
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
  },
  outputShape: {
    path: z.string().optional(),
    source: z.literal('base64').optional(),
    count: z.number().int(),
    barcodes: z.array(
      z.object({
        symbology: z.string(),
        payload: z.string(),
        confidence: z.number()
      })
    )
  }
} as const

export const macosDetectLanguageSchema = {
  name: 'macos_detect_language',
  description: '使用 macOS NaturalLanguage 框架纯离线识别文本语种与置信度',
  operation: 'read',
  shape: {
    text: z.string().min(1).describe('待检测文本'),
    maxHypotheses: z.number().int().min(1).max(10).optional().describe('返回候选语种数量，默认 3')
  },
  outputShape: {
    dominantLanguage: z.string().nullable(),
    hypotheses: z.array(
      z.object({
        language: z.string(),
        confidence: z.number()
      })
    )
  }
} as const

// -------------------- 剪贴板 / 通知 / 语音 / 快捷指令 --------------------

export const macosClipboardReadSchema = {
  name: 'macos_clipboard_read',
  description: '读取 macOS 系统剪贴板当前纯文本内容',
  operation: 'read',
  shape: {},
  outputShape: {
    text: z.string(),
    length: z.number().int()
  }
} as const

export const macosClipboardReadImageSchema = {
  name: 'macos_clipboard_read_image',
  description: '读取 macOS 系统剪贴板中的图片（PNG），支持 Vision OCR、返回 Base64 或 MCP 原生图片块',
  operation: 'read',
  shape: {
    maxDimension: z
      .number()
      .int()
      .min(64)
      .max(8192)
      .optional()
      .describe('等比缩放最大边长（像素），默认返回内联图片时缩放至 1920'),
    ocr: z.boolean().optional().describe('是否执行 Vision OCR 并返回识别文本，默认 true'),
    languages: z.array(z.string().min(1)).optional().describe('启用 ocr 时的识别语言列表'),
    returnBase64: z.boolean().optional().describe('是否在 JSON 结果中返回 base64 与 dataUri'),
    returnImage: z.boolean().optional().describe('是否以 MCP 原生 image 内容块返回图片（推荐多模态客户端使用）')
  },
  outputShape: {
    hasImage: z.boolean(),
    message: z.string().optional(),
    width: z.number().int().optional(),
    height: z.number().int().optional(),
    ocr: ocrImageOutputSchema.optional(),
    mimeType: z.string().optional(),
    base64: z.string().optional(),
    dataUri: z.string().optional(),
    byteLength: z.number().int().optional()
  }
} as const

export const macosClipboardWriteSchema = {
  name: 'macos_clipboard_write',
  description: '将文本写入 macOS 系统剪贴板',
  operation: 'write',
  shape: {
    text: z.string().describe('要写入剪贴板的文本')
  },
  outputShape: {
    written: z.boolean(),
    length: z.number().int()
  }
} as const

export const macosClipboardWriteImageSchema = {
  name: 'macos_clipboard_write_image',
  description: '将本地图片文件或 Base64 图片写入 macOS 系统剪贴板',
  operation: 'write',
  shape: {
    file: z.string().min(1).optional().describe('本地图片路径（与 base64 二选一）'),
    base64: z
      .string()
      .min(1)
      .optional()
      .describe('图片 Base64 内容（支持纯 Base64 或 data:image/...;base64,...，与 file 二选一）'),
    mimeType: z.string().min(1).optional().describe('可选图片 MIME 类型')
  },
  outputShape: {
    written: z.boolean(),
    source: z.enum(['file', 'base64']),
    width: z.number().int(),
    height: z.number().int()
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
    sound: z.string().optional().describe('提示音名称（如 Glass / Ping / Hero，可用 macos_sounds_list 查询）')
  },
  outputShape: {
    sent: z.boolean(),
    title: z.string().nullable(),
    message: z.string()
  }
} as const

export const macosSoundsListSchema = {
  name: 'macos_sounds_list',
  description: '列出 macOS 系统与用户目录可用的桌面通知提示音名称列表',
  operation: 'read',
  shape: {},
  outputShape: {
    count: z.number().int(),
    sounds: z.array(
      z.object({
        name: z.string(),
        path: z.string(),
        source: z.enum(['system', 'user'])
      })
    )
  }
} as const

export const macosSaySchema = {
  name: 'macos_say',
  description: '使用 macOS 系统语音合成（say）朗读文本',
  operation: 'execute',
  shape: {
    text: z.string().min(1).describe('要朗读的文本'),
    voice: z.string().optional().describe('语音名称（如 Tingting / Samantha，可用 macos_say_voices 查询）'),
    rate: z.number().int().min(80).max(400).optional().describe('语速（词/分钟）')
  },
  outputShape: {
    spoken: z.boolean(),
    length: z.number().int()
  }
} as const

export const macosSayVoicesSchema = {
  name: 'macos_say_voices',
  description: '列出 macOS 本机 say 命令可用的语音名称、语种与示例文本（支持按语种前缀筛选）',
  operation: 'read',
  shape: {
    locale: z.string().optional().describe('可选语种前缀筛选，如 zh / zh_CN / en / ja')
  },
  outputShape: {
    count: z.number().int(),
    voices: z.array(
      z.object({
        name: z.string(),
        locale: z.string(),
        sample: z.string()
      })
    )
  }
} as const

export const macosShortcutsListSchema = {
  name: 'macos_shortcuts_list',
  description: '列出本机 Apple 快捷指令（Shortcuts）名称列表',
  operation: 'read',
  shape: {
    folder: z.string().optional().describe('可选筛选文件夹名')
  },
  outputShape: {
    count: z.number().int(),
    shortcuts: z.array(z.string())
  }
} as const

export const macosShortcutsRunSchema = {
  name: 'macos_shortcuts_run',
  description: '运行指定名称的 Apple 快捷指令，支持传入文本并获取输出结果',
  operation: 'execute',
  shape: {
    name: z.string().min(1).describe('快捷指令名称'),
    inputText: z.string().optional().describe('可选标准输入文本')
  },
  outputShape: {
    name: z.string(),
    output: z.string()
  }
} as const

// -------------------- Finder / Spotlight / 浏览器 --------------------

export const macosFinderSelectionSchema = {
  name: 'macos_finder_selection',
  description: '获取访达（Finder）当前选中的文件或目录路径列表',
  operation: 'read',
  shape: {},
  outputShape: {
    count: z.number().int(),
    paths: z.array(z.string())
  }
} as const

export const macosFinderCurrentFolderSchema = {
  name: 'macos_finder_current_folder',
  description: '获取访达（Finder）当前最前窗口所在的目录路径',
  operation: 'read',
  shape: {},
  outputShape: {
    hasWindow: z.boolean(),
    path: z.string().nullable()
  }
} as const

export const macosFinderRevealSchema = {
  name: 'macos_finder_reveal',
  description: '在访达（Finder）中定位并高亮显示指定文件或目录',
  operation: 'execute',
  shape: {
    path: z.string().min(1).describe('文件或目录路径')
  },
  outputShape: {
    revealed: z.boolean(),
    path: z.string()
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
  },
  outputShape: {
    total: z.number().int(),
    count: z.number().int(),
    files: z.array(
      z.object({
        path: z.string(),
        name: z.string(),
        size: z.number().optional(),
        modified: z.string().optional()
      })
    )
  }
} as const

export const macosFileMetadataSchema = {
  name: 'macos_file_metadata',
  description: '使用 mdls 读取文件的 macOS Spotlight 元数据（如拍摄参数、来源 URL、尺寸、作者等）',
  operation: 'read',
  shape: {
    file: z.string().min(1).describe('文件路径'),
    keys: z.array(z.string().min(1)).optional().describe('可选指定元数据键列表，不传则返回全部非空属性')
  },
  outputShape: {
    path: z.string(),
    metadata: z.record(z.string(), z.string())
  }
} as const

export const macosBrowserTabsSchema = {
  name: 'macos_browser_tabs',
  description: '读取 macOS 浏览器当前打开的全部标签页标题与 URL',
  operation: 'read',
  shape: {
    browser: supportedBrowserEnum.optional().describe('目标浏览器，默认 Google Chrome')
  },
  outputShape: {
    browser: z.string(),
    count: z.number().int(),
    tabs: z.array(
      z.object({
        windowIndex: z.number().int(),
        tabIndex: z.number().int(),
        title: z.string(),
        url: z.string(),
        active: z.boolean()
      })
    )
  }
} as const

export const macosBrowserOpenSchema = {
  name: 'macos_browser_open',
  description: '在默认浏览器或指定浏览器中打开网页 URL',
  operation: 'execute',
  shape: {
    url: z.string().min(1).describe('要打开的 URL'),
    browser: z.string().optional().describe('可选指定浏览器名称（如 Safari / Google Chrome / Arc）')
  },
  outputShape: {
    opened: z.boolean(),
    url: z.string(),
    browser: z.string()
  }
} as const

export const macosBrowserActivateTabSchema = {
  name: 'macos_browser_activate_tab',
  description: '切换到并激活 macOS 浏览器的指定标签页（窗口与标签页序号来自 macos_browser_tabs）',
  operation: 'execute',
  shape: {
    browser: supportedBrowserEnum.optional().describe('目标浏览器，默认 Google Chrome'),
    windowIndex: z.number().int().min(1).describe('窗口序号（从 1 开始）'),
    tabIndex: z.number().int().min(1).describe('标签页序号（从 1 开始）')
  },
  outputShape: {
    activated: z.boolean(),
    browser: z.string(),
    windowIndex: z.number().int(),
    tabIndex: z.number().int(),
    title: z.string(),
    url: z.string()
  }
} as const

export const macosBrowserCloseTabSchema = {
  name: 'macos_browser_close_tab',
  description: '关闭 macOS 浏览器的指定标签页（窗口与标签页序号来自 macos_browser_tabs）',
  operation: 'execute',
  shape: {
    browser: supportedBrowserEnum.optional().describe('目标浏览器，默认 Google Chrome'),
    windowIndex: z.number().int().min(1).describe('窗口序号（从 1 开始）'),
    tabIndex: z.number().int().min(1).describe('标签页序号（从 1 开始）')
  },
  outputShape: {
    closed: z.boolean(),
    browser: z.string(),
    windowIndex: z.number().int(),
    tabIndex: z.number().int(),
    title: z.string(),
    url: z.string()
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
  },
  outputShape: {
    path: z.string().optional(),
    source: z.literal('base64').optional(),
    info: z.record(z.string(), z.union([z.string(), z.number()]))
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
    returnBase64: z.boolean().optional().describe('是否在结果中返回转换后的 base64 与 dataUri'),
    returnImage: z.boolean().optional().describe('是否以 MCP 原生 image 内容块返回转换后的图片')
  },
  outputShape: {
    source: z.string(),
    output: z.string().nullable(),
    format: z.string(),
    mimeType: z.string().optional(),
    base64: z.string().optional(),
    dataUri: z.string().optional(),
    byteLength: z.number().int().optional()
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
  },
  outputShape: {
    source: z.string(),
    output: z.string(),
    format: z.string()
  }
} as const

export const macosQuicklookThumbnailSchema = {
  name: 'macos_quicklook_thumbnail',
  description: '使用 QuickLook（qlmanage）为任意本地文件生成 PNG 缩略图预览',
  operation: 'write',
  shape: {
    file: z.string().min(1).describe('源文件路径'),
    outputDir: z.string().optional().describe('缩略图输出目录，默认源文件所在目录'),
    size: z.number().int().min(64).max(2048).optional().describe('缩略图尺寸（像素），默认 512'),
    returnImage: z.boolean().optional().describe('是否以 MCP 原生 image 内容块返回缩略图')
  },
  outputShape: {
    source: z.string(),
    thumbnail: z.string(),
    exists: z.boolean()
  }
} as const

// -------------------- 截屏 / 显示器 / 窗口 / 应用 / 系统状态 --------------------

export const macosScreenshotSchema = {
  name: 'macos_screenshot',
  description:
    '静默截取 macOS 屏幕、指定区域或指定应用窗口并保存为 PNG（需屏幕录制权限），可选缩放、Vision OCR、返回 Base64 或 MCP 原生图片块',
  operation: 'write',
  shape: {
    dest: z.string().optional().describe('保存路径，默认保存到系统临时目录'),
    display: z
      .number()
      .int()
      .min(1)
      .max(8)
      .optional()
      .describe('指定显示器编号（1 为主屏，可用 macos_displays_list 查询）'),
    region: z
      .object({
        x: z.number().int(),
        y: z.number().int(),
        width: z.number().int().min(1),
        height: z.number().int().min(1)
      })
      .optional()
      .describe('按屏幕坐标区域截屏（x, y, width, height）'),
    windowApp: z.string().min(1).optional().describe('按应用窗口截屏时的应用名称（如 Google Chrome / Safari）'),
    windowTitle: z.string().optional().describe('配合 windowApp 使用，可选窗口标题关键词'),
    maxDimension: z
      .number()
      .int()
      .min(64)
      .max(8192)
      .optional()
      .describe('等比缩放最大边长（像素），默认返回内联图片时自动缩放至 1920'),
    ocr: z.boolean().optional().describe('截屏后是否立即执行 Vision OCR 并返回识别文本'),
    languages: z.array(z.string().min(1)).optional().describe('启用 ocr 时的识别语言列表'),
    returnBase64: z.boolean().optional().describe('是否在 JSON 结果中返回截屏 PNG 的 base64 与 dataUri'),
    returnImage: z.boolean().optional().describe('是否以 MCP 原生 image 内容块返回截屏图片（推荐多模态客户端使用）')
  },
  outputShape: {
    path: z.string().nullable(),
    ocr: ocrImageOutputSchema.optional(),
    mimeType: z.string().optional(),
    base64: z.string().optional(),
    dataUri: z.string().optional(),
    byteLength: z.number().int().optional()
  }
} as const

export const macosDisplaysListSchema = {
  name: 'macos_displays_list',
  description: '列出所有已连接 macOS 显示器的编号、名称、缩放倍率及屏幕坐标系边界',
  operation: 'read',
  shape: {},
  outputShape: {
    count: z.number().int(),
    displays: z.array(
      z.object({
        index: z.number().int(),
        name: z.string(),
        isMain: z.boolean(),
        scale: z.number(),
        frame: displayRectOutputSchema,
        visibleFrame: displayRectOutputSchema
      })
    )
  }
} as const

export const macosAppsListSchema = {
  name: 'macos_apps_list',
  description: '列出当前正在运行的 macOS 前台应用及当前活跃应用',
  operation: 'read',
  shape: {},
  outputShape: {
    count: z.number().int(),
    apps: z.array(
      z.object({
        name: z.string(),
        bundleId: z.string(),
        frontmost: z.boolean(),
        visible: z.boolean()
      })
    )
  }
} as const

export const macosAppsInstalledSchema = {
  name: 'macos_apps_installed',
  description: '列出本机已安装的 macOS 应用程序名称与路径（支持按名称关键词过滤）',
  operation: 'read',
  shape: {
    query: z.string().optional().describe('可选应用名称或路径关键词'),
    limit: z.number().int().min(1).max(200).optional().describe('返回条数上限，默认 50')
  },
  outputShape: {
    total: z.number().int(),
    count: z.number().int(),
    apps: z.array(
      z.object({
        name: z.string(),
        path: z.string()
      })
    )
  }
} as const

export const macosAppOpenSchema = {
  name: 'macos_app_open',
  description: '启动或激活指定的 macOS 应用，可选同时打开目标文件或路径',
  operation: 'execute',
  shape: {
    app: z.string().min(1).describe('应用名称（如 Safari / Finder / Visual Studio Code）'),
    target: z.string().optional().describe('可选要打开的文件或目录路径')
  },
  outputShape: {
    opened: z.boolean(),
    app: z.string(),
    target: z.string().nullable()
  }
} as const

export const macosAppQuitSchema = {
  name: 'macos_app_quit',
  description: '优雅退出指定的 macOS 应用程序',
  operation: 'execute',
  shape: {
    app: z.string().min(1).describe('要退出的应用名称（如 Safari / Preview）')
  },
  outputShape: {
    quit: z.boolean(),
    app: z.string(),
    wasRunning: z.boolean()
  }
} as const

export const macosWindowsListSchema = {
  name: 'macos_windows_list',
  description: '列出当前打开窗口所属应用、标题、位置与尺寸（需辅助功能权限）',
  operation: 'read',
  shape: {
    app: z.string().optional().describe('可选仅查询指定应用的窗口')
  },
  outputShape: {
    count: z.number().int(),
    windows: z.array(
      z.object({
        app: z.string(),
        title: z.string(),
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number()
      })
    )
  }
} as const

export const macosWindowManageSchema = {
  name: 'macos_window_manage',
  description: '管理指定应用的窗口（聚焦、移动/调整大小、左右分屏、最大化、居中、最小化，需辅助功能权限）',
  operation: 'execute',
  shape: {
    app: z.string().min(1).describe('目标应用名称（如 Google Chrome / Visual Studio Code）'),
    action: z
      .enum(['focus', 'move_resize', 'tile_left', 'tile_right', 'maximize', 'center', 'minimize'])
      .describe('窗口操作类型'),
    titleContains: z.string().optional().describe('可选窗口标题关键词（不传默认匹配该应用第一个窗口）'),
    x: z.number().int().optional().describe('move_resize 时的目标 X 坐标'),
    y: z.number().int().optional().describe('move_resize 时的目标 Y 坐标'),
    width: z.number().int().min(100).optional().describe('move_resize 时的目标宽度'),
    height: z.number().int().min(100).optional().describe('move_resize 时的目标高度')
  },
  outputShape: {
    app: z.string(),
    title: z.string(),
    action: z.enum(['focus', 'move_resize', 'tile_left', 'tile_right', 'maximize', 'center', 'minimize']),
    x: z.number(),
    y: z.number(),
    width: z.number(),
    height: z.number()
  }
} as const

export const macosSystemStatusSchema = {
  name: 'macos_system_status',
  description: '查看 macOS 版本、电池电量与电源状态、系统音量/静音及深浅色模式',
  operation: 'read',
  shape: {},
  outputShape: {
    os: z.record(z.string(), z.string()),
    battery: z.string(),
    outputVolume: z.number().optional(),
    outputMuted: z.boolean().optional(),
    darkMode: z.boolean().optional()
  }
} as const

export const macosSetVolumeSchema = {
  name: 'macos_set_volume',
  description: '设置 macOS 系统输出音量（0-100）或静音状态',
  operation: 'write',
  shape: {
    volume: z.number().int().min(0).max(100).optional().describe('输出音量 0-100'),
    muted: z.boolean().optional().describe('是否静音')
  },
  outputShape: {
    updated: z.boolean(),
    volume: z.number().nullable(),
    muted: z.boolean().nullable()
  }
} as const

export const macosSetAppearanceSchema = {
  name: 'macos_set_appearance',
  description: '切换 macOS 外观模式（深色 / 浅色 / 切换）',
  operation: 'write',
  shape: {
    mode: z.enum(['dark', 'light', 'toggle']).describe('dark（深色）、light（浅色）或 toggle（切换）')
  },
  outputShape: {
    darkMode: z.boolean()
  }
} as const

export const macosToolsSchema = [
  macosOcrImageSchema,
  macosOcrLanguagesSchema,
  macosOcrPdfSchema,
  macosDetectBarcodesSchema,
  macosDetectLanguageSchema,
  macosClipboardReadSchema,
  macosClipboardReadImageSchema,
  macosClipboardWriteSchema,
  macosClipboardWriteImageSchema,
  macosNotifySchema,
  macosSoundsListSchema,
  macosSaySchema,
  macosSayVoicesSchema,
  macosShortcutsListSchema,
  macosShortcutsRunSchema,
  macosFinderSelectionSchema,
  macosFinderCurrentFolderSchema,
  macosFinderRevealSchema,
  macosSpotlightSearchSchema,
  macosFileMetadataSchema,
  macosBrowserTabsSchema,
  macosBrowserOpenSchema,
  macosBrowserActivateTabSchema,
  macosBrowserCloseTabSchema,
  macosImageInfoSchema,
  macosImageConvertSchema,
  macosDocConvertSchema,
  macosQuicklookThumbnailSchema,
  macosScreenshotSchema,
  macosDisplaysListSchema,
  macosAppsListSchema,
  macosAppsInstalledSchema,
  macosAppOpenSchema,
  macosAppQuitSchema,
  macosWindowsListSchema,
  macosWindowManageSchema,
  macosSystemStatusSchema,
  macosSetVolumeSchema,
  macosSetAppearanceSchema
] as const

export const macosToolMap = {
  macos_ocr_image: { schema: macosOcrImageSchema, handler: macosOcrImage },
  macos_ocr_languages: { schema: macosOcrLanguagesSchema, handler: macosOcrLanguages },
  macos_ocr_pdf: { schema: macosOcrPdfSchema, handler: macosOcrPdf },
  macos_detect_barcodes: { schema: macosDetectBarcodesSchema, handler: macosDetectBarcodes },
  macos_detect_language: { schema: macosDetectLanguageSchema, handler: macosDetectLanguage },
  macos_clipboard_read: { schema: macosClipboardReadSchema, handler: macosClipboardRead },
  macos_clipboard_read_image: { schema: macosClipboardReadImageSchema, handler: macosClipboardReadImage },
  macos_clipboard_write: { schema: macosClipboardWriteSchema, handler: macosClipboardWrite },
  macos_clipboard_write_image: { schema: macosClipboardWriteImageSchema, handler: macosClipboardWriteImage },
  macos_notify: { schema: macosNotifySchema, handler: macosNotify },
  macos_sounds_list: { schema: macosSoundsListSchema, handler: macosSoundsList },
  macos_say: { schema: macosSaySchema, handler: macosSay },
  macos_say_voices: { schema: macosSayVoicesSchema, handler: macosSayVoices },
  macos_shortcuts_list: { schema: macosShortcutsListSchema, handler: macosShortcutsList },
  macos_shortcuts_run: { schema: macosShortcutsRunSchema, handler: macosShortcutsRun },
  macos_finder_selection: { schema: macosFinderSelectionSchema, handler: macosFinderSelection },
  macos_finder_current_folder: { schema: macosFinderCurrentFolderSchema, handler: macosFinderCurrentFolder },
  macos_finder_reveal: { schema: macosFinderRevealSchema, handler: macosFinderReveal },
  macos_spotlight_search: { schema: macosSpotlightSearchSchema, handler: macosSpotlightSearch },
  macos_file_metadata: { schema: macosFileMetadataSchema, handler: macosFileMetadata },
  macos_browser_tabs: { schema: macosBrowserTabsSchema, handler: macosBrowserTabs },
  macos_browser_open: { schema: macosBrowserOpenSchema, handler: macosBrowserOpen },
  macos_browser_activate_tab: { schema: macosBrowserActivateTabSchema, handler: macosBrowserActivateTab },
  macos_browser_close_tab: { schema: macosBrowserCloseTabSchema, handler: macosBrowserCloseTab },
  macos_image_info: { schema: macosImageInfoSchema, handler: macosImageInfo },
  macos_image_convert: { schema: macosImageConvertSchema, handler: macosImageConvert },
  macos_doc_convert: { schema: macosDocConvertSchema, handler: macosDocConvert },
  macos_quicklook_thumbnail: { schema: macosQuicklookThumbnailSchema, handler: macosQuicklookThumbnail },
  macos_screenshot: { schema: macosScreenshotSchema, handler: macosScreenshot },
  macos_displays_list: { schema: macosDisplaysListSchema, handler: macosDisplaysList },
  macos_apps_list: { schema: macosAppsListSchema, handler: macosAppsList },
  macos_apps_installed: { schema: macosAppsInstalledSchema, handler: macosAppsInstalled },
  macos_app_open: { schema: macosAppOpenSchema, handler: macosAppOpen },
  macos_app_quit: { schema: macosAppQuitSchema, handler: macosAppQuit },
  macos_windows_list: { schema: macosWindowsListSchema, handler: macosWindowsList },
  macos_window_manage: { schema: macosWindowManageSchema, handler: macosWindowManage },
  macos_system_status: { schema: macosSystemStatusSchema, handler: macosSystemStatus },
  macos_set_volume: { schema: macosSetVolumeSchema, handler: macosSetVolume },
  macos_set_appearance: { schema: macosSetAppearanceSchema, handler: macosSetAppearance }
} as const

export const toolsSchema = macosToolsSchema
export const toolMap = macosToolMap
