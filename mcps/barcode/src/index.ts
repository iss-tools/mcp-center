import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import {
  buildPrintableLabelSheetHtml,
  collectDecodableImagesInDir,
  decodeCodesFromBatch,
  decodeCodesFromImage,
  generateBarcode,
  generateQrCode,
  type GeneratedCodeOutput
} from './engine.js'
import { CODE_FORMATS, GENERATE_BARCODE_FORMAT_IDS } from './formats.js'
import { buildQrPayloadDetailed, type StructuredPayloadType } from './payloads.js'
import { validateBarcode, type ValidateScheme } from './validator.js'

export interface BarcodeContext {
  workspace: string
}

function resolveUserPath(raw: string, workspace: string): string {
  const trimmed = raw.trim()
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(workspace, trimmed)
}

function safeFileStem(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64)
  return cleaned || fallback
}

const generatedOutputShape = {
  format: z.string(),
  outputFormat: z.enum(['png', 'svg', 'terminal']),
  text: z.string(),
  mimeType: z.string(),
  bytes: z.number(),
  outputPath: z.string().optional(),
  dataUri: z.string().optional(),
  svg: z.string().optional(),
  terminal: z.string().optional()
}

const formatInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.enum(['2d', '1d']),
  bwipBcid: z.string(),
  zxingFormat: z.string(),
  canGenerate: z.boolean(),
  canDecode: z.boolean(),
  charset: z.string(),
  useCase: z.string()
})

const decodedItemSchema = z.object({
  format: z.string(),
  text: z.string(),
  rawHex: z.string(),
  orientation: z.number(),
  isInverted: z.boolean(),
  imagePath: z.string().optional(),
  position: z
    .object({
      topLeft: z.object({ x: z.number(), y: z.number() }),
      topRight: z.object({ x: z.number(), y: z.number() }),
      bottomRight: z.object({ x: z.number(), y: z.number() }),
      bottomLeft: z.object({ x: z.number(), y: z.number() })
    })
    .optional(),
  parsed: z
    .object({
      type: z.string(),
      fields: z.record(z.union([z.string(), z.boolean(), z.number()]))
    })
    .optional(),
  validation: z
    .object({
      scheme: z.string(),
      valid: z.boolean(),
      expectedCheckDigit: z.string(),
      region: z.string().optional(),
      message: z.string()
    })
    .optional()
})

export const barcodeToolsSchema = {
  code_list_formats: {
    name: 'code_list_formats',
    operation: 'read' as const,
    description: '列出支持的 1D/2D 条码与二维码制式、字符集规范与适用场景，可按类别过滤',
    shape: {
      category: z.enum(['all', '1d', '2d']).optional().describe('过滤类别：all（默认）/ 1d / 2d')
    },
    outputShape: {
      total: z.number(),
      formats: z.array(formatInfoSchema)
    }
  },

  qr_generate: {
    name: 'qr_generate',
    operation: 'read' as const,
    description: '生成二维码（支持 PNG / SVG / 终端字符画、容错率、尺寸与配色，可保存到文件或直接返回预览图）',
    shape: {
      text: z.string().min(1).describe('要编码进二维码的文本或链接'),
      outputFormat: z.enum(['png', 'svg', 'terminal']).optional().describe('输出格式：png（默认）/ svg / terminal'),
      errorCorrection: z
        .enum(['L', 'M', 'Q', 'H'])
        .optional()
        .describe('容错等级：L(7%) / M(15%,默认) / Q(25%) / H(30%)'),
      width: z.number().int().min(64).max(2048).optional().describe('PNG/SVG 像素宽度（默认 320）'),
      margin: z.number().int().min(0).max(16).optional().describe('静区边距模块数（默认 2）'),
      darkColor: z.string().optional().describe('前景色 HEX（默认 #000000）'),
      lightColor: z.string().optional().describe('背景色 HEX（默认 #ffffff）'),
      outputPath: z.string().optional().describe('可选保存文件路径（相对工作区或绝对路径）'),
      includeDataUri: z.boolean().optional().describe('是否在 JSON 中附带 dataUri（未指定保存路径时默认 true）')
    },
    outputShape: generatedOutputShape
  },

  barcode_generate: {
    name: 'barcode_generate',
    operation: 'read' as const,
    description:
      '生成 1D/2D 工业与商业条码（Code128 / EAN-13 / EAN-8 / UPC-A / Code39 / ITF-14 / DataMatrix / PDF417 / Aztec 等）',
    shape: {
      format: z
        .enum(GENERATE_BARCODE_FORMAT_IDS)
        .describe('条码制式（如 code128、ean13、upca、datamatrix、pdf417、aztec）'),
      text: z.string().min(1).describe('条码内容（如商品编号、SKU、物流单号）'),
      outputFormat: z.enum(['png', 'svg']).optional().describe('输出格式：png（默认）或 svg'),
      scale: z.number().int().min(1).max(10).optional().describe('像素缩放倍数（默认 3）'),
      height: z.number().min(4).max(100).optional().describe('一维码高度（毫米，默认 14）'),
      includeText: z.boolean().optional().describe('是否在条码下方显示人类可读明文（一维码默认 true）'),
      rotate: z.enum(['N', 'R', 'L', 'I']).optional().describe('旋转方向：N(0°) / R(右90°) / L(左90°) / I(180°)'),
      padding: z.number().int().min(0).max(40).optional().describe('四周留白像素（默认 8）'),
      backgroundColor: z.string().optional().describe('背景色 HEX（默认 #ffffff）'),
      barColor: z.string().optional().describe('条码颜色 HEX（默认 #000000）'),
      outputPath: z.string().optional().describe('可选保存文件路径（相对工作区或绝对路径）'),
      includeDataUri: z.boolean().optional().describe('是否在 JSON 中附带 dataUri（未指定保存路径时默认 true）')
    },
    outputShape: generatedOutputShape
  },

  code_decode: {
    description:
      '离线识别图片中的所有 1D/2D 条码与二维码（支持单图多码、多图/目录批量扫码、Base64/Data URI），自动反解 Wi-Fi/名片/TOTP/支付码并校验商品码',
    name: 'code_decode',
    operation: 'read' as const,
    shape: {
      imagePath: z.string().optional().describe('单张本地图片文件路径（PNG / JPG / WebP / GIF / BMP）'),
      imagePaths: z.array(z.string()).max(50).optional().describe('批量扫码：多张本地图片路径列表（最多 50 张）'),
      dir: z.string().optional().describe('批量扫码：扫描指定目录下的所有位图图片（最多 50 张）'),
      imageBase64: z.string().optional().describe('图片 Base64 或 Data URI（支持直接粘贴或拖拽上传）'),
      formats: z
        .array(z.string())
        .optional()
        .describe('可选限定识别的码制列表（如 ["qrcode", "code128"]），留空自动全码制识别'),
      maxSymbols: z.number().int().min(1).max(64).optional().describe('单图最多识别码数（默认 16）'),
      tryHarder: z.boolean().optional().describe('开启高精度扫描（默认 true）'),
      tryRotate: z.boolean().optional().describe('自动尝试 90°/180°/270° 旋转识别（默认 true）'),
      tryInvert: z.boolean().optional().describe('自动尝试反色码识别（默认 true）')
    },
    outputShape: {
      count: z.number(),
      source: z.enum(['file', 'base64', 'batch']),
      imagePath: z.string().optional(),
      files: z
        .array(
          z.object({
            imagePath: z.string(),
            ok: z.boolean(),
            count: z.number(),
            error: z.string().optional()
          })
        )
        .optional(),
      codes: z.array(decodedItemSchema)
    }
  },

  code_batch_generate: {
    name: 'code_batch_generate',
    operation: 'read' as const,
    description:
      '批量生成多个条码或二维码（如商品 SKU、工牌、资产标签），支持保存到目录、返回内联图库或导出 A4 可打印标签页 HTML',
    shape: {
      items: z
        .array(
          z.object({
            id: z.string().optional().describe('可选条目标识（用于输出文件名与标签标题）'),
            text: z.string().min(1).describe('编码内容'),
            format: z.enum(GENERATE_BARCODE_FORMAT_IDS).optional().describe('单条码制（默认沿用 defaultFormat）'),
            outputPath: z.string().optional().describe('可选单条自定义输出路径')
          })
        )
        .min(1)
        .max(100)
        .describe('批量生成条目列表（最多 100 条）'),
      defaultFormat: z.enum(GENERATE_BARCODE_FORMAT_IDS).optional().describe('默认码制（默认 qrcode）'),
      outputFormat: z.enum(['png', 'svg']).optional().describe('输出图片格式：png（默认）或 svg'),
      outputDir: z.string().optional().describe('批量输出目录（指定后按 id/序号自动保存文件）'),
      printSheetPath: z
        .string()
        .optional()
        .describe('可选导出 A4 网格可打印标签页 HTML 路径（支持浏览器一键打印/存 PDF）'),
      printSheetTitle: z.string().optional().describe('打印标签页标题（配合 printSheetPath 使用）'),
      includeText: z.boolean().optional().describe('一维码是否显示底部明文'),
      scale: z.number().int().min(1).max(10).optional().describe('条码缩放倍数（默认 3）'),
      width: z.number().int().min(64).max(2048).optional().describe('二维码宽度（默认 320）')
    },
    outputShape: {
      total: z.number(),
      succeeded: z.number(),
      failed: z.number(),
      outputDir: z.string().optional(),
      printSheetPath: z.string().optional(),
      items: z.array(
        z.object({
          id: z.string(),
          format: z.string(),
          text: z.string(),
          ok: z.boolean(),
          bytes: z.number().optional(),
          outputPath: z.string().optional(),
          dataUri: z.string().optional(),
          error: z.string().optional()
        })
      )
    }
  },

  qr_payload_build: {
    name: 'qr_payload_build',
    operation: 'read' as const,
    description:
      '构造标准结构化二维码负载（Wi-Fi / vCard / MECARD 名片 / TOTP 两步验证 / 日历事件 / 邮件 / 短信 / 电话 / 坐标 / UTM 链接），支持直接出图与自动生成 TOTP 密钥',
    shape: {
      type: z
        .enum(['wifi', 'vcard', 'mecard', 'totp', 'event', 'email', 'sms', 'tel', 'geo', 'url'])
        .describe('负载协议类型'),
      generateImage: z.boolean().optional().describe('是否直接生成二维码图片（默认 true）'),
      outputFormat: z.enum(['png', 'svg', 'terminal']).optional().describe('直接出图格式：png（默认）/ svg / terminal'),
      outputPath: z.string().optional().describe('可选二维码保存路径'),
      ssid: z.string().optional().describe('[wifi] Wi-Fi 名称'),
      password: z.string().optional().describe('[wifi] Wi-Fi 密码'),
      encryption: z
        .enum(['WPA', 'WEP', 'nopass'])
        .optional()
        .describe('[wifi] 加密方式（默认有密码 WPA，无密码 nopass）'),
      hidden: z.boolean().optional().describe('[wifi] 是否隐藏 SSID'),
      fullName: z.string().optional().describe('[vcard / mecard] 姓名'),
      phone: z.string().optional().describe('[vcard / mecard / sms / tel] 电话号码'),
      email: z.string().optional().describe('[vcard / mecard / email] 邮箱地址'),
      org: z.string().optional().describe('[vcard / mecard] 公司 / 组织'),
      title: z.string().optional().describe('[vcard] 职位'),
      url: z.string().optional().describe('[vcard / mecard / url] 网址'),
      address: z.string().optional().describe('[vcard / mecard] 地址'),
      issuer: z.string().optional().describe('[totp] 签发方名称（如 GitHub）'),
      account: z.string().optional().describe('[totp] 账号名'),
      secret: z.string().optional().describe('[totp] Base32 密钥（留空自动生成 160-bit 安全随机密钥）'),
      digits: z.number().int().min(6).max(8).optional().describe('[totp] 验证码位数（默认 6）'),
      period: z.number().int().min(15).max(120).optional().describe('[totp] 刷新周期秒数（默认 30）'),
      algorithm: z.enum(['SHA1', 'SHA256', 'SHA512']).optional().describe('[totp] 哈希算法（默认 SHA1）'),
      summary: z.string().optional().describe('[event] 日历事件标题'),
      start: z.string().optional().describe('[event] 开始时间（ISO 8601 或 YYYYMMDDTHHMMSSZ）'),
      end: z.string().optional().describe('[event] 结束时间'),
      location: z.string().optional().describe('[event] 地点'),
      description: z.string().optional().describe('[event] 描述'),
      to: z.string().optional().describe('[email / sms / tel] 接收人'),
      subject: z.string().optional().describe('[email] 邮件主题'),
      body: z.string().optional().describe('[email / sms] 正文内容'),
      lat: z.number().min(-90).max(90).optional().describe('[geo] 纬度'),
      lng: z.number().min(-180).max(180).optional().describe('[geo] 经度'),
      utmSource: z.string().optional().describe('[url] utm_source'),
      utmMedium: z.string().optional().describe('[url] utm_medium'),
      utmCampaign: z.string().optional().describe('[url] utm_campaign')
    },
    outputShape: {
      type: z.string(),
      payload: z.string(),
      generatedSecret: z.string().optional(),
      outputFormat: z.enum(['png', 'svg', 'terminal']).optional(),
      bytes: z.number().optional(),
      outputPath: z.string().optional(),
      dataUri: z.string().optional(),
      svg: z.string().optional(),
      terminal: z.string().optional()
    }
  },

  barcode_validate: {
    name: 'barcode_validate',
    operation: 'read' as const,
    description:
      '离线校验或自动补算常见条码与编号校验位（EAN-13 / EAN-8 / UPC-A / GTIN-14 / ISBN-13 / ISBN-10 / Luhn），并解析 GS1 国家/地区前缀',
    shape: {
      code: z.string().min(1).describe('待校验或待补算校验位的数字串（支持含空格或短横杠分隔）'),
      scheme: z
        .enum(['auto', 'ean13', 'ean8', 'upca', 'gtin14', 'isbn13', 'isbn10', 'luhn'])
        .optional()
        .describe('校验规则：auto（默认自动识别）/ ean13 / ean8 / upca / gtin14 / isbn13 / isbn10 / luhn')
    },
    outputShape: {
      scheme: z.string(),
      input: z.string(),
      normalized: z.string(),
      valid: z.boolean(),
      hasCheckDigit: z.boolean(),
      expectedCheckDigit: z.string(),
      actualCheckDigit: z.string().optional(),
      completedCode: z.string(),
      region: z.string().optional(),
      message: z.string()
    }
  }
} as const

export const barcodeToolMap = {
  code_list_formats: {
    schema: barcodeToolsSchema.code_list_formats,
    async handler(args: Record<string, unknown>) {
      const category = (args.category as 'all' | '1d' | '2d' | undefined) ?? 'all'
      const formats = category === 'all' ? [...CODE_FORMATS] : CODE_FORMATS.filter((f) => f.category === category)
      return { total: formats.length, formats }
    }
  },

  qr_generate: {
    schema: barcodeToolsSchema.qr_generate,
    async handler(args: Record<string, unknown>, ctx: BarcodeContext) {
      const outputPath =
        typeof args.outputPath === 'string' && args.outputPath.trim()
          ? resolveUserPath(args.outputPath, ctx.workspace)
          : undefined
      return generateQrCode({
        text: String(args.text ?? ''),
        outputFormat: args.outputFormat as 'png' | 'svg' | 'terminal' | undefined,
        errorCorrection: args.errorCorrection as 'L' | 'M' | 'Q' | 'H' | undefined,
        width: typeof args.width === 'number' ? args.width : undefined,
        margin: typeof args.margin === 'number' ? args.margin : undefined,
        darkColor: typeof args.darkColor === 'string' ? args.darkColor : undefined,
        lightColor: typeof args.lightColor === 'string' ? args.lightColor : undefined,
        outputPath,
        includeDataUri: typeof args.includeDataUri === 'boolean' ? args.includeDataUri : undefined
      })
    }
  },

  barcode_generate: {
    schema: barcodeToolsSchema.barcode_generate,
    async handler(args: Record<string, unknown>, ctx: BarcodeContext) {
      const outputPath =
        typeof args.outputPath === 'string' && args.outputPath.trim()
          ? resolveUserPath(args.outputPath, ctx.workspace)
          : undefined
      return generateBarcode({
        format: String(args.format ?? 'code128'),
        text: String(args.text ?? ''),
        outputFormat: args.outputFormat as 'png' | 'svg' | undefined,
        scale: typeof args.scale === 'number' ? args.scale : undefined,
        height: typeof args.height === 'number' ? args.height : undefined,
        includeText: typeof args.includeText === 'boolean' ? args.includeText : undefined,
        rotate: args.rotate as 'N' | 'R' | 'L' | 'I' | undefined,
        padding: typeof args.padding === 'number' ? args.padding : undefined,
        backgroundColor: typeof args.backgroundColor === 'string' ? args.backgroundColor : undefined,
        barColor: typeof args.barColor === 'string' ? args.barColor : undefined,
        outputPath,
        includeDataUri: typeof args.includeDataUri === 'boolean' ? args.includeDataUri : undefined
      })
    }
  },

  code_decode: {
    schema: barcodeToolsSchema.code_decode,
    async handler(args: Record<string, unknown>, ctx: BarcodeContext) {
      const commonOpts = {
        formats: Array.isArray(args.formats) ? args.formats.map(String) : undefined,
        maxSymbols: typeof args.maxSymbols === 'number' ? args.maxSymbols : undefined,
        tryHarder: typeof args.tryHarder === 'boolean' ? args.tryHarder : undefined,
        tryRotate: typeof args.tryRotate === 'boolean' ? args.tryRotate : undefined,
        tryInvert: typeof args.tryInvert === 'boolean' ? args.tryInvert : undefined
      }

      const batchPaths: string[] = []
      if (Array.isArray(args.imagePaths)) {
        for (const p of args.imagePaths) {
          if (typeof p === 'string' && p.trim()) {
            batchPaths.push(resolveUserPath(p, ctx.workspace))
          }
        }
      }
      if (typeof args.dir === 'string' && args.dir.trim()) {
        const resolvedDir = resolveUserPath(args.dir, ctx.workspace)
        const dirImages = await collectDecodableImagesInDir(resolvedDir)
        batchPaths.push(...dirImages)
      }

      if (batchPaths.length > 0) {
        const deduped = Array.from(new Set(batchPaths))
        return decodeCodesFromBatch(deduped, commonOpts)
      }

      if (typeof args.dir === 'string' && args.dir.trim()) {
        return { count: 0, source: 'batch' as const, files: [], codes: [] }
      }

      const imagePath =
        typeof args.imagePath === 'string' && args.imagePath.trim()
          ? resolveUserPath(args.imagePath, ctx.workspace)
          : undefined
      return decodeCodesFromImage({
        ...commonOpts,
        imagePath,
        imageBase64: typeof args.imageBase64 === 'string' ? args.imageBase64 : undefined
      })
    }
  },

  code_batch_generate: {
    schema: barcodeToolsSchema.code_batch_generate,
    async handler(args: Record<string, unknown>, ctx: BarcodeContext) {
      const rawItems = Array.isArray(args.items) ? (args.items as Array<Record<string, unknown>>) : []
      const defaultFormat = (args.defaultFormat as string | undefined) ?? 'qrcode'
      const outputFormat = (args.outputFormat as 'png' | 'svg' | undefined) ?? 'png'
      const outputDir =
        typeof args.outputDir === 'string' && args.outputDir.trim()
          ? resolveUserPath(args.outputDir, ctx.workspace)
          : undefined
      const printSheetPath =
        typeof args.printSheetPath === 'string' && args.printSheetPath.trim()
          ? resolveUserPath(args.printSheetPath, ctx.workspace)
          : undefined

      if (outputDir) {
        await fs.mkdir(outputDir, { recursive: true })
      }

      const results: Array<{
        id: string
        format: string
        text: string
        ok: boolean
        bytes?: number
        outputPath?: string
        dataUri?: string
        error?: string
      }> = []
      const sheetCards: Array<{ id: string; format: string; text: string; dataUri: string }> = []

      for (let i = 0; i < rawItems.length; i += 1) {
        const entry = rawItems[i] ?? {}
        const id =
          typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `code-${String(i + 1).padStart(3, '0')}`
        const format = typeof entry.format === 'string' && entry.format.trim() ? entry.format.trim() : defaultFormat
        const text = String(entry.text ?? '')
        const ext = outputFormat === 'svg' ? 'svg' : 'png'
        const targetPath =
          typeof entry.outputPath === 'string' && entry.outputPath.trim()
            ? resolveUserPath(entry.outputPath, ctx.workspace)
            : outputDir
              ? path.join(outputDir, `${safeFileStem(id, `code-${i + 1}`)}.${ext}`)
              : undefined

        const needDataUri = !targetPath || Boolean(printSheetPath)
        try {
          let generated: GeneratedCodeOutput
          if (format === 'qrcode') {
            generated = await generateQrCode({
              text,
              outputFormat,
              width: typeof args.width === 'number' ? args.width : undefined,
              outputPath: targetPath,
              includeDataUri: needDataUri
            })
          } else {
            generated = await generateBarcode({
              format,
              text,
              outputFormat,
              scale: typeof args.scale === 'number' ? args.scale : undefined,
              includeText: typeof args.includeText === 'boolean' ? args.includeText : undefined,
              outputPath: targetPath,
              includeDataUri: needDataUri
            })
          }
          if (printSheetPath && generated.dataUri) {
            sheetCards.push({ id, format: generated.format, text, dataUri: generated.dataUri })
          }
          results.push({
            id,
            format: generated.format,
            text,
            ok: true,
            bytes: generated.bytes,
            ...(generated.outputPath ? { outputPath: generated.outputPath } : {}),
            ...(!targetPath && generated.dataUri ? { dataUri: generated.dataUri } : {})
          })
        } catch (err) {
          results.push({
            id,
            format,
            text,
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          })
        }
      }

      if (printSheetPath && sheetCards.length > 0) {
        const title =
          typeof args.printSheetTitle === 'string' && args.printSheetTitle.trim()
            ? args.printSheetTitle.trim()
            : 'Barcode & QR Label Sheet'
        const html = buildPrintableLabelSheetHtml(title, sheetCards)
        await fs.mkdir(path.dirname(printSheetPath), { recursive: true })
        await fs.writeFile(printSheetPath, html, 'utf8')
      }

      const succeeded = results.filter((r) => r.ok).length
      return {
        total: results.length,
        succeeded,
        failed: results.length - succeeded,
        ...(outputDir ? { outputDir } : {}),
        ...(printSheetPath && sheetCards.length > 0 ? { printSheetPath } : {}),
        items: results
      }
    }
  },

  qr_payload_build: {
    schema: barcodeToolsSchema.qr_payload_build,
    async handler(args: Record<string, unknown>, ctx: BarcodeContext) {
      const type = String(args.type) as StructuredPayloadType
      const built = buildQrPayloadDetailed({
        type,
        ssid: typeof args.ssid === 'string' ? args.ssid : undefined,
        password: typeof args.password === 'string' ? args.password : undefined,
        encryption: args.encryption as 'WPA' | 'WEP' | 'nopass' | undefined,
        hidden: typeof args.hidden === 'boolean' ? args.hidden : undefined,
        fullName: typeof args.fullName === 'string' ? args.fullName : undefined,
        phone: typeof args.phone === 'string' ? args.phone : undefined,
        email: typeof args.email === 'string' ? args.email : undefined,
        org: typeof args.org === 'string' ? args.org : undefined,
        title: typeof args.title === 'string' ? args.title : undefined,
        url: typeof args.url === 'string' ? args.url : undefined,
        address: typeof args.address === 'string' ? args.address : undefined,
        issuer: typeof args.issuer === 'string' ? args.issuer : undefined,
        account: typeof args.account === 'string' ? args.account : undefined,
        secret: typeof args.secret === 'string' ? args.secret : undefined,
        digits: typeof args.digits === 'number' ? args.digits : undefined,
        period: typeof args.period === 'number' ? args.period : undefined,
        algorithm: args.algorithm as 'SHA1' | 'SHA256' | 'SHA512' | undefined,
        summary: typeof args.summary === 'string' ? args.summary : undefined,
        start: typeof args.start === 'string' ? args.start : undefined,
        end: typeof args.end === 'string' ? args.end : undefined,
        location: typeof args.location === 'string' ? args.location : undefined,
        description: typeof args.description === 'string' ? args.description : undefined,
        to: typeof args.to === 'string' ? args.to : undefined,
        subject: typeof args.subject === 'string' ? args.subject : undefined,
        body: typeof args.body === 'string' ? args.body : undefined,
        lat: typeof args.lat === 'number' ? args.lat : undefined,
        lng: typeof args.lng === 'number' ? args.lng : undefined,
        utmSource: typeof args.utmSource === 'string' ? args.utmSource : undefined,
        utmMedium: typeof args.utmMedium === 'string' ? args.utmMedium : undefined,
        utmCampaign: typeof args.utmCampaign === 'string' ? args.utmCampaign : undefined
      })

      const shouldGenerate = args.generateImage !== false
      if (!shouldGenerate) {
        return {
          type,
          payload: built.payload,
          ...(built.generatedSecret ? { generatedSecret: built.generatedSecret } : {})
        }
      }

      const outputPath =
        typeof args.outputPath === 'string' && args.outputPath.trim()
          ? resolveUserPath(args.outputPath, ctx.workspace)
          : undefined
      const generated = await generateQrCode({
        text: built.payload,
        outputFormat: (args.outputFormat as 'png' | 'svg' | 'terminal' | undefined) ?? 'png',
        outputPath
      })
      return {
        type,
        payload: built.payload,
        ...(built.generatedSecret ? { generatedSecret: built.generatedSecret } : {}),
        outputFormat: generated.outputFormat,
        bytes: generated.bytes,
        ...(generated.outputPath ? { outputPath: generated.outputPath } : {}),
        ...(generated.dataUri ? { dataUri: generated.dataUri } : {}),
        ...(generated.svg ? { svg: generated.svg } : {}),
        ...(generated.terminal ? { terminal: generated.terminal } : {}),
        ...(generated.__mcpImage ? { __mcpImage: generated.__mcpImage } : {})
      }
    }
  },

  barcode_validate: {
    schema: barcodeToolsSchema.barcode_validate,
    async handler(args: Record<string, unknown>) {
      return validateBarcode(String(args.code ?? ''), (args.scheme as ValidateScheme | undefined) ?? 'auto')
    }
  }
} satisfies Record<
  string,
  {
    schema: {
      name: string
      operation: 'read' | 'write' | 'delete' | 'execute'
      description: string
      shape: Record<string, z.ZodTypeAny>
      outputShape: Record<string, z.ZodTypeAny>
    }
    handler: (input: Record<string, unknown>, ctx: BarcodeContext) => Promise<unknown>
  }
>

export { CODE_FORMATS, findCodeFormat } from './formats.js'
export { buildQrPayload, buildQrPayloadDetailed, generateBase32Secret, parseStructuredPayload } from './payloads.js'
export { validateBarcode, validateDecodedRetailCode } from './validator.js'
export {
  buildPrintableLabelSheetHtml,
  collectDecodableImagesInDir,
  decodeCodesFromBatch,
  decodeCodesFromImage,
  generateBarcode,
  generateQrCode
} from './engine.js'
