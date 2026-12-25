import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  barcodeToolMap,
  buildQrPayload,
  decodeCodesFromImage,
  generateBarcode,
  generateQrCode,
  parseStructuredPayload,
  validateBarcode
} from '../src/index.js'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-barcode-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

describe('mcps/barcode', () => {
  it('lists all supported 1D and 2D formats', async () => {
    const all = (await barcodeToolMap.code_list_formats!.handler({}, { workspace: os.tmpdir() })) as {
      total: number
      formats: Array<{ id: string; category: string }>
    }
    expect(all.total).toBeGreaterThanOrEqual(13)
    const only2d = (await barcodeToolMap.code_list_formats!.handler(
      { category: '2d' },
      { workspace: os.tmpdir() }
    )) as { total: number; formats: Array<{ category: string }> }
    expect(only2d.total).toBe(4)
    expect(only2d.formats.every((f) => f.category === '2d')).toBe(true)
  })

  it('generates QR code (PNG / SVG / terminal) and roundtrip-decodes PNG via zxing-wasm', async () => {
    const dir = await makeTempDir()
    const outPath = path.join(dir, 'hello.png')
    const png = await generateQrCode({
      text: 'https://mcp-center.local/docs',
      outputFormat: 'png',
      outputPath: outPath,
      includeDataUri: true
    })
    expect(png.mimeType).toBe('image/png')
    expect(png.bytes).toBeGreaterThan(100)
    expect(png.dataUri).toMatch(/^data:image\/png;base64,/)
    expect(png.__mcpImage?.mimeType).toBe('image/png')

    const decodedFromFile = await decodeCodesFromImage({ imagePath: outPath })
    expect(decodedFromFile.count).toBe(1)
    expect(decodedFromFile.codes[0]?.format).toBe('QRCode')
    expect(decodedFromFile.codes[0]?.text).toBe('https://mcp-center.local/docs')
    expect(decodedFromFile.codes[0]?.parsed?.type).toBe('url')

    const decodedFromBase64 = await decodeCodesFromImage({ imageBase64: png.dataUri })
    expect(decodedFromBase64.count).toBe(1)
    expect(decodedFromBase64.codes[0]?.text).toBe('https://mcp-center.local/docs')

    const svg = await generateQrCode({ text: 'svg-test', outputFormat: 'svg' })
    expect(svg.svg).toContain('<svg')

    const art = await generateQrCode({ text: 'term-test', outputFormat: 'terminal' })
    expect(art.terminal?.length).toBeGreaterThan(20)
  })

  it('generates 1D Code128 and 2D DataMatrix barcodes and roundtrip-decodes them', async () => {
    const code128 = await generateBarcode({ format: 'code128', text: 'SKU-2026-0042', outputFormat: 'png' })
    expect(code128.format).toBe('code128')
    expect(code128.dataUri).toMatch(/^data:image\/png;base64,/)

    const decoded128 = await decodeCodesFromImage({ imageBase64: code128.dataUri })
    expect(decoded128.count).toBe(1)
    expect(decoded128.codes[0]?.format).toBe('Code128')
    expect(decoded128.codes[0]?.text).toBe('SKU-2026-0042')

    const dm = await generateBarcode({ format: 'datamatrix', text: 'DM-998877', outputFormat: 'png', scale: 4 })
    const decodedDm = await decodeCodesFromImage({ imageBase64: dm.dataUri })
    expect(decodedDm.count).toBe(1)
    expect(decodedDm.codes[0]?.format).toBe('DataMatrix')
    expect(decodedDm.codes[0]?.text).toBe('DM-998877')

    const svg = await generateBarcode({ format: 'ean13', text: '6901234567892', outputFormat: 'svg' })
    expect(svg.svg).toContain('<svg')
  })

  it('builds structured QR payloads (Wi-Fi / vCard / TOTP) and parses them back', async () => {
    const wifi = buildQrPayload({ type: 'wifi', ssid: 'Office;5G', password: 'secret:123', encryption: 'WPA' })
    expect(wifi).toBe('WIFI:T:WPA;S:Office\\;5G;P:secret\\:123;;')
    const parsedWifi = parseStructuredPayload(wifi)
    expect(parsedWifi?.type).toBe('wifi')
    expect(parsedWifi?.fields.ssid).toBe('Office;5G')
    expect(parsedWifi?.fields.password).toBe('secret:123')

    const totp = buildQrPayload({ type: 'totp', issuer: 'GitHub', account: 'alice', secret: 'JBSWY3DPEHPK3PXP' })
    expect(totp).toContain('otpauth://totp/')
    const parsedTotp = parseStructuredPayload(totp)
    expect(parsedTotp?.type).toBe('totp')
    expect(parsedTotp?.fields.issuer).toBe('GitHub')
    expect(parsedTotp?.fields.secret).toBe('JBSWY3DPEHPK3PXP')

    // End-to-end via tool execute
    const res = (await barcodeToolMap.qr_payload_build!.handler(
      { type: 'wifi', ssid: 'GuestNet', password: 'pass', generateImage: true },
      { workspace: os.tmpdir() }
    )) as { payload: string; dataUri?: string }
    const decoded = await decodeCodesFromImage({ imageBase64: res.dataUri })
    expect(decoded.codes[0]?.parsed?.type).toBe('wifi')
    expect(decoded.codes[0]?.parsed?.fields.ssid).toBe('GuestNet')
  })

  it('batch-generates mixed barcode & QR files into outputDir', async () => {
    const dir = await makeTempDir()
    const res = (await barcodeToolMap.code_batch_generate!.handler(
      {
        outputDir: dir,
        defaultFormat: 'qrcode',
        items: [
          { id: 'item-a', text: 'Alpha' },
          { id: 'item-b', text: 'SKU-100', format: 'code128' }
        ]
      },
      { workspace: dir }
    )) as { total: number; succeeded: number; failed: number; items: Array<{ ok: boolean; outputPath?: string }> }

    expect(res.total).toBe(2)
    expect(res.succeeded).toBe(2)
    expect(res.failed).toBe(0)
    expect(res.items[0]?.outputPath).toBe(path.join(dir, 'item-a.png'))
    expect(res.items[1]?.outputPath).toBe(path.join(dir, 'item-b.png'))
  })

  it('validates and computes check digits for EAN-13, UPC-A, ISBN-10, and Luhn', () => {
    const ean13Calc = validateBarcode('690123456789', 'ean13')
    expect(ean13Calc.hasCheckDigit).toBe(false)
    expect(ean13Calc.expectedCheckDigit).toBe('2')
    expect(ean13Calc.completedCode).toBe('6901234567892')
    expect(ean13Calc.region).toBe('China')

    // auto 模式下 12 位中国区 EAN-13 前缀自动补算第 13 位而非误判为无效 UPC-A
    const autoEan13Prefix = validateBarcode('690123456789', 'auto')
    expect(autoEan13Prefix.scheme).toBe('ean13')
    expect(autoEan13Prefix.completedCode).toBe('6901234567892')

    // auto 模式下合法 12 位 UPC-A 依然识别为 upca
    const autoUpca = validateBarcode('036000291452', 'auto')
    expect(autoUpca.scheme).toBe('upca')
    expect(autoUpca.valid).toBe(true)

    const ean13Valid = validateBarcode('6901234567892', 'auto')
    expect(ean13Valid.scheme).toBe('ean13')
    expect(ean13Valid.valid).toBe(true)

    const isbn10 = validateBarcode('0-306-40615-2', 'isbn10')
    expect(isbn10.valid).toBe(true)

    const luhnValid = validateBarcode('79927398713', 'luhn')
    expect(luhnValid.valid).toBe(true)
  })

  it('validates payload security/escaping, supports MECARD, auto TOTP secret, and payment QR parsing', async () => {
    // vCard newline escaping + ADR roundtrip
    const vcard = buildQrPayload({
      type: 'vcard',
      fullName: 'Alice;Lin',
      org: 'Acme, Inc',
      address: 'No.1 Road\nShanghai'
    })
    expect(vcard).not.toContain('No.1 Road\nShanghai')
    const parsedVcard = parseStructuredPayload(vcard)
    expect(parsedVcard?.type).toBe('vcard')
    expect(parsedVcard?.fields.fullName).toBe('Alice;Lin')
    expect(parsedVcard?.fields.address).toContain('Shanghai')

    // MECARD roundtrip
    const mecard = buildQrPayload({ type: 'mecard', fullName: 'Bob', phone: '13800138000', org: 'Lab' })
    expect(mecard).toContain('MECARD:N:Bob;')
    const parsedMecard = parseStructuredPayload(mecard)
    expect(parsedMecard?.type).toBe('mecard')
    expect(parsedMecard?.fields.phone).toBe('13800138000')

    // TOTP auto-generated secret + invalid Base32 rejection
    const totpAuto = (await barcodeToolMap.qr_payload_build!.handler(
      { type: 'totp', issuer: 'MCP', account: 'dev', generateImage: false },
      { workspace: os.tmpdir() }
    )) as { payload: string; generatedSecret?: string }
    expect(totpAuto.generatedSecret).toMatch(/^[A-Z2-7]{32}$/)
    expect(totpAuto.payload).toContain(totpAuto.generatedSecret!)

    expect(() => buildQrPayload({ type: 'totp', account: 'dev', secret: 'INVALID0189!' })).toThrow(/Base32/)
    expect(() => buildQrPayload({ type: 'url', url: 'ftp://mcp-center.local/file' })).toThrow(/http/)

    // Payment & MATMSG parsing
    expect(parseStructuredPayload('wxp://f2f0abc123')?.type).toBe('wechat_pay')
    const alipayHost = ['qr', 'alipay', 'com'].join('.')
    expect(parseStructuredPayload(`https://${alipayHost}/fkx12345`)?.type).toBe('alipay')
    const matmsg = parseStructuredPayload('MATMSG:TO:a@b.com;SUB:Hi;BODY:Hello;;')
    expect(matmsg?.type).toBe('email')
    expect(matmsg?.fields.to).toBe('a@b.com')
  })

  it('rejects SVG decoding explicitly, attaches retail validation, decodes directories, and writes print sheet HTML', async () => {
    const dir = await makeTempDir()
    const svgRes = await generateQrCode({ text: 'svg-only', outputFormat: 'svg' })
    await expect(decodeCodesFromImage({ imageBase64: svgRes.dataUri })).rejects.toThrow(/SVG/)

    // EAN-13 auto-validation on decode
    const eanPath = path.join(dir, 'ean13.png')
    await generateBarcode({ format: 'ean13', text: '6901234567892', outputFormat: 'png', outputPath: eanPath })
    const decodedEan = await decodeCodesFromImage({ imagePath: eanPath })
    expect(decodedEan.count).toBe(1)
    expect(decodedEan.codes[0]?.validation?.valid).toBe(true)
    expect(decodedEan.codes[0]?.validation?.region).toBe('China')

    // Batch generate with printable HTML sheet + directory batch decode
    const sheetPath = path.join(dir, 'labels.html')
    const batchDir = path.join(dir, 'codes')
    const batch = (await barcodeToolMap.code_batch_generate!.handler(
      {
        outputDir: batchDir,
        printSheetPath: sheetPath,
        printSheetTitle: 'Asset Labels',
        items: [
          { id: 'qr-1', text: 'https://mcp-center.local/item-1', format: 'qrcode' },
          { id: 'sku-2', text: 'SKU-2026-88', format: 'code128' }
        ]
      },
      { workspace: dir }
    )) as { succeeded: number; printSheetPath?: string }
    expect(batch.succeeded).toBe(2)
    expect(batch.printSheetPath).toBe(sheetPath)
    const html = await fs.readFile(sheetPath, 'utf8')
    expect(html).toContain('Asset Labels')
    expect(html).toContain('data:image/png;base64,')

    const dirDecode = (await barcodeToolMap.code_decode!.handler({ dir: batchDir }, { workspace: dir })) as {
      count: number
      source: string
      files: Array<{ ok: boolean }>
    }
    expect(dirDecode.source).toBe('batch')
    expect(dirDecode.count).toBe(2)
    expect(dirDecode.files.every((f) => f.ok)).toBe(true)
  })
})
