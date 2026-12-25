export interface CodeFormatInfo {
  id: string
  name: string
  category: '2d' | '1d'
  bwipBcid: string
  zxingFormat: string
  canGenerate: boolean
  canDecode: boolean
  charset: string
  useCase: string
}

export const CODE_FORMATS: readonly CodeFormatInfo[] = [
  {
    id: 'qrcode',
    name: 'QR Code',
    category: '2d',
    bwipBcid: 'qrcode',
    zxingFormat: 'QRCode',
    canGenerate: true,
    canDecode: true,
    charset: 'UTF-8 / 二进制（最高约 2953 字节）',
    useCase: '网址、Wi-Fi、名片、支付、通用扫码'
  },
  {
    id: 'datamatrix',
    name: 'Data Matrix',
    category: '2d',
    bwipBcid: 'datamatrix',
    zxingFormat: 'DataMatrix',
    canGenerate: true,
    canDecode: true,
    charset: 'ASCII / ISO-8859-1 / 二进制',
    useCase: '电子元器件、医疗器械、工业小尺寸标识'
  },
  {
    id: 'pdf417',
    name: 'PDF417',
    category: '2d',
    bwipBcid: 'pdf417',
    zxingFormat: 'PDF417',
    canGenerate: true,
    canDecode: true,
    charset: 'ASCII / 字节流（高容量堆叠二维码）',
    useCase: '登机牌、证件、物流面单、票据'
  },
  {
    id: 'aztec',
    name: 'Aztec Code',
    category: '2d',
    bwipBcid: 'azteccode',
    zxingFormat: 'Aztec',
    canGenerate: true,
    canDecode: true,
    charset: 'ASCII / ISO-8859-1 / 二进制',
    useCase: '铁路车票、航空电子票（无需静区）'
  },
  {
    id: 'code128',
    name: 'Code 128',
    category: '1d',
    bwipBcid: 'code128',
    zxingFormat: 'Code128',
    canGenerate: true,
    canDecode: true,
    charset: '完整 ASCII 128 字符',
    useCase: '快递物流、仓储 SKU、内部资产编号'
  },
  {
    id: 'ean13',
    name: 'EAN-13',
    category: '1d',
    bwipBcid: 'ean13',
    zxingFormat: 'EAN-13',
    canGenerate: true,
    canDecode: true,
    charset: '12 或 13 位纯数字（第 13 位为校验位）',
    useCase: '全球零售商品条码、图书 ISBN-13'
  },
  {
    id: 'ean8',
    name: 'EAN-8',
    category: '1d',
    bwipBcid: 'ean8',
    zxingFormat: 'EAN-8',
    canGenerate: true,
    canDecode: true,
    charset: '7 或 8 位纯数字（第 8 位为校验位）',
    useCase: '小包装零售商品条码'
  },
  {
    id: 'upca',
    name: 'UPC-A',
    category: '1d',
    bwipBcid: 'upca',
    zxingFormat: 'UPC-A',
    canGenerate: true,
    canDecode: true,
    charset: '11 或 12 位纯数字（第 12 位为校验位）',
    useCase: '北美零售商品条码'
  },
  {
    id: 'upce',
    name: 'UPC-E',
    category: '1d',
    bwipBcid: 'upce',
    zxingFormat: 'UPC-E',
    canGenerate: true,
    canDecode: true,
    charset: '6~8 位压缩数字格式',
    useCase: '北美小包装商品条码'
  },
  {
    id: 'code39',
    name: 'Code 39',
    category: '1d',
    bwipBcid: 'code39',
    zxingFormat: 'Code39',
    canGenerate: true,
    canDecode: true,
    charset: '0-9、A-Z、- . $ / + % 与空格',
    useCase: '工业制造、汽车、医疗与资产标签'
  },
  {
    id: 'code93',
    name: 'Code 93',
    category: '1d',
    bwipBcid: 'code93',
    zxingFormat: 'Code93',
    canGenerate: true,
    canDecode: true,
    charset: '0-9、A-Z 与符号（比 Code39 更紧凑）',
    useCase: '邮政分拣、物流与电子元件标签'
  },
  {
    id: 'itf14',
    name: 'ITF-14',
    category: '1d',
    bwipBcid: 'itf14',
    zxingFormat: 'ITF',
    canGenerate: true,
    canDecode: true,
    charset: '13 或 14 位纯数字（外箱 GTIN-14）',
    useCase: '瓦楞纸箱外包装物流条码'
  },
  {
    id: 'codabar',
    name: 'Codabar',
    category: '1d',
    bwipBcid: 'rationalizedCodabar',
    zxingFormat: 'Codabar',
    canGenerate: true,
    canDecode: true,
    charset: '0-9、- $ : / . + 及起止符 A-D',
    useCase: '血库、图书馆、部分快递单'
  }
] as const

export const GENERATE_BARCODE_FORMAT_IDS = CODE_FORMATS.map((f) => f.id) as [string, ...string[]]

const FORMAT_MAP = new Map<string, CodeFormatInfo>(CODE_FORMATS.map((f) => [f.id, f]))

export function findCodeFormat(id: string): CodeFormatInfo | undefined {
  const key = id
    .trim()
    .toLowerCase()
    .replace(/[\s_-]/g, '')
  for (const [k, v] of FORMAT_MAP.entries()) {
    if (k === key || v.zxingFormat.toLowerCase().replace(/[\s_-]/g, '') === key) return v
  }
  return undefined
}
