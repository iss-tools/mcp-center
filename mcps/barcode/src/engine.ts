import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import bwipjs from 'bwip-js/node'
import QRCode from 'qrcode'
import { prepareZXingModule, readBarcodes, type BarcodeFormat, type ReaderOptions } from 'zxing-wasm/reader'
import { findCodeFormat } from './formats.js'
import { parseStructuredPayload, type ParsedStructuredPayload } from './payloads.js'
import { validateDecodedRetailCode, type BarcodeValidationResult } from './validator.js'

const require = createRequire(import.meta.url)
let zxingPrepared = false

export const MAX_DECODE_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_BATCH_DECODE_IMAGES = 50
const DECODABLE_IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp)$/i

function ensureOfflineZxing(): void {
  if (zxingPrepared) return
  const wasmPath = require.resolve('zxing-wasm/reader/zxing_reader.wasm')
  const wasmBuf = fsSync.readFileSync(wasmPath)
  prepareZXingModule({
    overrides: {
      wasmBinary: wasmBuf.buffer.slice(wasmBuf.byteOffset, wasmBuf.byteOffset + wasmBuf.byteLength)
    }
  })
  zxingPrepared = true
}

export interface GeneratedCodeOutput {
  format: string
  outputFormat: 'png' | 'svg' | 'terminal'
  text: string
  mimeType: string
  bytes: number
  outputPath?: string
  dataUri?: string
  svg?: string
  terminal?: string
  __mcpImage?: { data: string; mimeType: string }
}

export interface GenerateQrOptions {
  text: string
  outputFormat?: 'png' | 'svg' | 'terminal'
  errorCorrection?: 'L' | 'M' | 'Q' | 'H'
  width?: number
  margin?: number
  darkColor?: string
  lightColor?: string
  outputPath?: string
  includeDataUri?: boolean
}

export async function generateQrCode(opts: GenerateQrOptions): Promise<GeneratedCodeOutput> {
  const text = opts.text
  if (!text) throw new Error('二维码内容 text 不能为空')

  const outputFormat = opts.outputFormat ?? 'png'
  const errorCorrectionLevel = opts.errorCorrection ?? 'M'
  const width = opts.width ?? 320
  const margin = opts.margin ?? 2
  const color = {
    dark: opts.darkColor ?? '#000000',
    light: opts.lightColor ?? '#ffffff'
  }

  if (outputFormat === 'terminal') {
    const art = await QRCode.toString(text, {
      type: 'utf8',
      errorCorrectionLevel,
      margin
    })
    const buf = Buffer.from(art, 'utf8')
    let outputPath: string | undefined
    if (opts.outputPath) {
      await fs.mkdir(path.dirname(opts.outputPath), { recursive: true })
      await fs.writeFile(opts.outputPath, buf)
      outputPath = opts.outputPath
    }
    return {
      format: 'qrcode',
      outputFormat: 'terminal',
      text,
      mimeType: 'text/plain; charset=utf-8',
      bytes: buf.length,
      ...(outputPath ? { outputPath } : {}),
      terminal: art
    }
  }

  if (outputFormat === 'svg') {
    const svg = await QRCode.toString(text, {
      type: 'svg',
      errorCorrectionLevel,
      width,
      margin,
      color
    })
    const buf = Buffer.from(svg, 'utf8')
    let outputPath: string | undefined
    if (opts.outputPath) {
      await fs.mkdir(path.dirname(opts.outputPath), { recursive: true })
      await fs.writeFile(opts.outputPath, buf)
      outputPath = opts.outputPath
    }
    const includeDataUri = opts.includeDataUri ?? !outputPath
    return {
      format: 'qrcode',
      outputFormat: 'svg',
      text,
      mimeType: 'image/svg+xml',
      bytes: buf.length,
      ...(outputPath ? { outputPath } : {}),
      ...(includeDataUri ? { dataUri: `data:image/svg+xml;base64,${buf.toString('base64')}` } : {}),
      svg
    }
  }

  // PNG
  const pngBuffer = await QRCode.toBuffer(text, {
    type: 'png',
    errorCorrectionLevel,
    width,
    margin,
    color
  })
  let outputPath: string | undefined
  if (opts.outputPath) {
    await fs.mkdir(path.dirname(opts.outputPath), { recursive: true })
    await fs.writeFile(opts.outputPath, pngBuffer)
    outputPath = opts.outputPath
  }
  const base64 = pngBuffer.toString('base64')
  const includeDataUri = opts.includeDataUri ?? !outputPath
  return {
    format: 'qrcode',
    outputFormat: 'png',
    text,
    mimeType: 'image/png',
    bytes: pngBuffer.length,
    ...(outputPath ? { outputPath } : {}),
    ...(includeDataUri ? { dataUri: `data:image/png;base64,${base64}` } : {}),
    __mcpImage: { data: base64, mimeType: 'image/png' }
  }
}

export interface GenerateBarcodeOptions {
  format: string
  text: string
  outputFormat?: 'png' | 'svg'
  scale?: number
  height?: number
  includeText?: boolean
  rotate?: 'N' | 'R' | 'L' | 'I'
  padding?: number
  backgroundColor?: string
  barColor?: string
  outputPath?: string
  includeDataUri?: boolean
}

function normalizeHexColor(input: string | undefined): string | undefined {
  if (!input) return undefined
  const clean = input.trim().replace(/^#/, '')
  return /^[0-9a-fA-F]{6}$/.test(clean) ? clean : undefined
}

export async function generateBarcode(opts: GenerateBarcodeOptions): Promise<GeneratedCodeOutput> {
  const formatInfo = findCodeFormat(opts.format)
  if (!formatInfo || !formatInfo.canGenerate) {
    throw new Error(`不支持的条码格式：${opts.format}，请调用 code_list_formats 查看受支持列表`)
  }
  const text = opts.text.trim()
  if (!text) throw new Error('条码内容 text 不能为空')

  const outputFormat = opts.outputFormat ?? 'png'
  const bg = normalizeHexColor(opts.backgroundColor) ?? 'ffffff'
  const bar = normalizeHexColor(opts.barColor) ?? '000000'
  const bwipOpts: bwipjs.RenderOptions = {
    bcid: formatInfo.bwipBcid,
    text,
    scale: opts.scale ?? 3,
    ...(opts.height !== undefined ? { height: opts.height } : formatInfo.category === '1d' ? { height: 14 } : {}),
    includetext: opts.includeText ?? formatInfo.category === '1d',
    textxalign: 'center',
    rotate: opts.rotate ?? 'N',
    paddingwidth: opts.padding ?? 8,
    paddingheight: opts.padding ?? 8,
    backgroundcolor: bg,
    barcolor: bar
  }

  if (outputFormat === 'svg') {
    const svg = bwipjs.toSVG(bwipOpts)
    const buf = Buffer.from(svg, 'utf8')
    let outputPath: string | undefined
    if (opts.outputPath) {
      await fs.mkdir(path.dirname(opts.outputPath), { recursive: true })
      await fs.writeFile(opts.outputPath, buf)
      outputPath = opts.outputPath
    }
    const includeDataUri = opts.includeDataUri ?? !outputPath
    return {
      format: formatInfo.id,
      outputFormat: 'svg',
      text,
      mimeType: 'image/svg+xml',
      bytes: buf.length,
      ...(outputPath ? { outputPath } : {}),
      ...(includeDataUri ? { dataUri: `data:image/svg+xml;base64,${buf.toString('base64')}` } : {}),
      svg
    }
  }

  const pngBuffer = await bwipjs.toBuffer(bwipOpts)
  let outputPath: string | undefined
  if (opts.outputPath) {
    await fs.mkdir(path.dirname(opts.outputPath), { recursive: true })
    await fs.writeFile(opts.outputPath, pngBuffer)
    outputPath = opts.outputPath
  }
  const base64 = pngBuffer.toString('base64')
  const includeDataUri = opts.includeDataUri ?? !outputPath
  return {
    format: formatInfo.id,
    outputFormat: 'png',
    text,
    mimeType: 'image/png',
    bytes: pngBuffer.length,
    ...(outputPath ? { outputPath } : {}),
    ...(includeDataUri ? { dataUri: `data:image/png;base64,${base64}` } : {}),
    __mcpImage: { data: base64, mimeType: 'image/png' }
  }
}

export interface DecodedCodeItem {
  format: string
  text: string
  rawHex: string
  orientation: number
  isInverted: boolean
  imagePath?: string
  position?: {
    topLeft: { x: number; y: number }
    topRight: { x: number; y: number }
    bottomRight: { x: number; y: number }
    bottomLeft: { x: number; y: number }
  }
  parsed?: ParsedStructuredPayload
  validation?: {
    scheme: string
    valid: boolean
    expectedCheckDigit: string
    region?: string
    message: string
  }
}

export interface DecodeImageOptions {
  imagePath?: string
  imageBase64?: string
  formats?: string[]
  maxSymbols?: number
  tryHarder?: boolean
  tryRotate?: boolean
  tryInvert?: boolean
}

function guessMimeFromExt(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.svg') return 'image/svg+xml'
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.bmp') return 'image/bmp'
  return 'image/png'
}

function looksLikeSvgBuffer(buf: Buffer): boolean {
  const head = buf.subarray(0, 512).toString('utf8').trimStart()
  return /^<svg[\s>]/i.test(head) || (/^<\?xml/i.test(head) && /<svg[\s>]/i.test(head))
}

function parseBase64Input(raw: string): { buffer: Buffer; mimeType: string } {
  const trimmed = raw.trim()
  const dataUriMatch = /^data:([^;,]+);base64,(.+)$/is.exec(trimmed)
  if (dataUriMatch) {
    return {
      mimeType: dataUriMatch[1]!.trim().toLowerCase(),
      buffer: Buffer.from(dataUriMatch[2]!.replace(/\s+/g, ''), 'base64')
    }
  }
  return {
    mimeType: 'image/png',
    buffer: Buffer.from(trimmed.replace(/\s+/g, ''), 'base64')
  }
}

function toValidationSummary(v: BarcodeValidationResult | undefined) {
  if (!v) return undefined
  return {
    scheme: v.scheme,
    valid: v.valid,
    expectedCheckDigit: v.expectedCheckDigit,
    ...(v.region ? { region: v.region } : {}),
    message: v.message
  }
}

export async function decodeCodesFromImage(opts: DecodeImageOptions): Promise<{
  count: number
  codes: DecodedCodeItem[]
  source: 'file' | 'base64'
  imagePath?: string
}> {
  let buffer: Buffer
  let mimeType: string
  let source: 'file' | 'base64'

  if (opts.imagePath) {
    const stat = await fs.stat(opts.imagePath)
    if (stat.size > MAX_DECODE_IMAGE_BYTES) {
      throw new Error(
        `图片体积过大（${(stat.size / (1024 * 1024)).toFixed(1)} MB），单图识别上限为 ${MAX_DECODE_IMAGE_BYTES / (1024 * 1024)} MB`
      )
    }
    mimeType = guessMimeFromExt(opts.imagePath)
    if (mimeType === 'image/svg+xml') {
      throw new Error('暂不支持直接识别 SVG 矢量图，请先转换为 PNG / JPEG / WebP 等位图后再扫码')
    }
    buffer = await fs.readFile(opts.imagePath)
    source = 'file'
  } else if (opts.imageBase64) {
    const parsed = parseBase64Input(opts.imageBase64)
    buffer = parsed.buffer
    mimeType = parsed.mimeType
    source = 'base64'
    if (buffer.length > MAX_DECODE_IMAGE_BYTES) {
      throw new Error(
        `图片体积过大（${(buffer.length / (1024 * 1024)).toFixed(1)} MB），单图识别上限为 ${MAX_DECODE_IMAGE_BYTES / (1024 * 1024)} MB`
      )
    }
    if (mimeType === 'image/svg+xml') {
      throw new Error('暂不支持直接识别 SVG 矢量图，请先转换为 PNG / JPEG / WebP 等位图后再扫码')
    }
  } else {
    throw new Error('请提供 imagePath（本地图片路径）、imagePaths / dir（批量）或 imageBase64（Base64 / Data URI）')
  }

  if (buffer.length === 0) {
    throw new Error('图片数据为空')
  }
  if (looksLikeSvgBuffer(buffer)) {
    throw new Error('检测到 SVG 矢量图内容，离线解码仅支持 PNG / JPEG / WebP / GIF / BMP 位图')
  }

  const zxingFormats: BarcodeFormat[] = []
  if (Array.isArray(opts.formats) && opts.formats.length > 0) {
    for (const f of opts.formats) {
      const info = findCodeFormat(f)
      if (info) zxingFormats.push(info.zxingFormat as BarcodeFormat)
    }
  }

  const readerOptions: ReaderOptions = {
    tryHarder: opts.tryHarder ?? true,
    tryRotate: opts.tryRotate ?? true,
    tryInvert: opts.tryInvert ?? true,
    tryDownscale: true,
    maxNumberOfSymbols: opts.maxSymbols ?? 16,
    ...(zxingFormats.length > 0 ? { formats: zxingFormats } : {})
  }

  ensureOfflineZxing()
  const blob = new Blob([new Uint8Array(buffer)], { type: mimeType })
  const results = await readBarcodes(blob, readerOptions)

  const codes: DecodedCodeItem[] = results
    .filter((r) => r.isValid && !r.error)
    .map((r) => {
      const rawHex = Buffer.from(r.bytes).toString('hex')
      const parsed = parseStructuredPayload(r.text)
      const validation = toValidationSummary(validateDecodedRetailCode(r.format, r.text))
      return {
        format: r.format,
        text: r.text,
        rawHex,
        orientation: r.orientation,
        isInverted: r.isInverted,
        ...(opts.imagePath ? { imagePath: opts.imagePath } : {}),
        ...(r.position ? { position: r.position } : {}),
        ...(parsed ? { parsed } : {}),
        ...(validation ? { validation } : {})
      }
    })

  return {
    count: codes.length,
    codes,
    source,
    ...(opts.imagePath ? { imagePath: opts.imagePath } : {})
  }
}

export async function collectDecodableImagesInDir(dirPath: string): Promise<string[]> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!DECODABLE_IMAGE_EXT_RE.test(entry.name)) continue
    files.push(path.join(dirPath, entry.name))
  }
  files.sort()
  return files.slice(0, MAX_BATCH_DECODE_IMAGES)
}

export async function decodeCodesFromBatch(
  imagePaths: string[],
  opts: Omit<DecodeImageOptions, 'imagePath' | 'imageBase64'>
): Promise<{
  count: number
  source: 'batch'
  files: Array<{ imagePath: string; ok: boolean; count: number; error?: string }>
  codes: DecodedCodeItem[]
}> {
  const limited = imagePaths.slice(0, MAX_BATCH_DECODE_IMAGES)
  const files: Array<{ imagePath: string; ok: boolean; count: number; error?: string }> = []
  const codes: DecodedCodeItem[] = []

  for (const imagePath of limited) {
    try {
      const res = await decodeCodesFromImage({ ...opts, imagePath })
      files.push({ imagePath, ok: true, count: res.count })
      codes.push(...res.codes)
    } catch (err) {
      files.push({
        imagePath,
        ok: false,
        count: 0,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  return {
    count: codes.length,
    source: 'batch',
    files,
    codes
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function buildPrintableLabelSheetHtml(
  title: string,
  items: ReadonlyArray<{ id: string; format: string; text: string; dataUri: string }>
): string {
  const safeTitle = escapeHtml(title || 'Barcode & QR Label Sheet')
  const cards = items
    .map(
      (item) => `      <article class="card">
        <div class="meta"><span class="id">${escapeHtml(item.id)}</span><span class="fmt">${escapeHtml(item.format)}</span></div>
        <div class="img-wrap"><img src="${item.dataUri}" alt="${escapeHtml(item.id)}" /></div>
        <div class="code-text">${escapeHtml(item.text)}</div>
      </article>`
    )
    .join('\n')

  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeTitle}</title>
    <style>
      @page { size: A4; margin: 12mm; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        padding: 16px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        color: #111827;
        background: #f9fafb;
      }
      header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 14px;
        padding-bottom: 10px;
        border-bottom: 1px solid #e5e7eb;
      }
      header h1 { margin: 0; font-size: 16px; font-weight: 600; }
      header button {
        padding: 6px 12px;
        border: 1px solid #d1d5db;
        border-radius: 6px;
        background: #ffffff;
        font-size: 12px;
        cursor: pointer;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 12px;
      }
      .card {
        break-inside: avoid;
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 10px;
        border: 1px solid #e5e7eb;
        border-radius: 8px;
        background: #ffffff;
      }
      .meta {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: 11px;
        color: #4b5563;
      }
      .id { font-weight: 600; color: #111827; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .fmt { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; text-transform: uppercase; }
      .img-wrap {
        display: flex;
        align-items: center;
        justify-content: center;
        min-height: 110px;
        padding: 6px;
      }
      .img-wrap img {
        max-width: 100%;
        max-height: 140px;
        object-fit: contain;
        image-rendering: pixelated;
      }
      .code-text {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 11px;
        text-align: center;
        word-break: break-all;
        color: #374151;
      }
      @media print {
        body { background: #ffffff; padding: 0; }
        header { display: none; }
        .card { border-color: #d1d5db; }
      }
    </style>
  </head>
  <body>
    <header>
      <h1>${safeTitle} (${items.length})</h1>
      <button type="button" onclick="window.print()">Print / Save PDF</button>
    </header>
    <main class="grid">
${cards}
    </main>
  </body>
</html>
`
}
