export type ValidateScheme = 'auto' | 'ean13' | 'ean8' | 'upca' | 'gtin14' | 'isbn13' | 'isbn10' | 'luhn'

export interface BarcodeValidationResult {
  scheme: Exclude<ValidateScheme, 'auto'>
  input: string
  normalized: string
  valid: boolean
  hasCheckDigit: boolean
  expectedCheckDigit: string
  actualCheckDigit?: string
  completedCode: string
  region?: string
  message: string
}

function gs1CheckDigit(digits: string): string {
  let sum = 0
  // 从右向左交替乘 3 和 1
  for (let i = digits.length - 1, pos = 0; i >= 0; i -= 1, pos += 1) {
    const d = Number(digits[i])
    sum += pos % 2 === 0 ? d * 3 : d
  }
  return String((10 - (sum % 10)) % 10)
}

function luhnCheckDigit(digitsWithoutCheck: string): string {
  let sum = 0
  for (let i = digitsWithoutCheck.length - 1, pos = 0; i >= 0; i -= 1, pos += 1) {
    let d = Number(digitsWithoutCheck[i])
    if (pos % 2 === 0) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
  }
  return String((10 - (sum % 10)) % 10)
}

function isbn10CheckDigit(first9: string): string {
  let sum = 0
  for (let i = 0; i < 9; i += 1) {
    sum += Number(first9[i]) * (10 - i)
  }
  const rem = (11 - (sum % 11)) % 11
  return rem === 10 ? 'X' : String(rem)
}

function lookupGs1Region(ean13: string): string | undefined {
  if (ean13.length !== 13) return undefined
  const p3 = Number(ean13.slice(0, 3))
  if (p3 >= 0 && p3 <= 139) return 'US / Canada (GS1 US)'
  if (p3 >= 300 && p3 <= 379) return 'France'
  if (p3 >= 400 && p3 <= 440) return 'Germany'
  if ((p3 >= 450 && p3 <= 459) || (p3 >= 490 && p3 <= 499)) return 'Japan'
  if (p3 >= 460 && p3 <= 469) return 'Russia'
  if (p3 === 471) return 'Taiwan'
  if (p3 === 489) return 'Hong Kong'
  if (p3 >= 500 && p3 <= 509) return 'United Kingdom'
  if (p3 >= 690 && p3 <= 699) return 'China'
  if (p3 >= 800 && p3 <= 839) return 'Italy'
  if (p3 >= 840 && p3 <= 849) return 'Spain'
  if (p3 === 880) return 'South Korea'
  if (p3 === 885) return 'Thailand'
  if (p3 === 888) return 'Singapore'
  if (p3 === 890) return 'India'
  if (p3 === 893) return 'Vietnam'
  if (p3 === 899) return 'Indonesia'
  if (p3 >= 930 && p3 <= 939) return 'Australia'
  if (p3 === 978 || p3 === 979) return 'Bookland (ISBN-13)'
  if (p3 === 977) return 'ISSN Periodicals'
  return undefined
}

function detectScheme(cleaned: string): Exclude<ValidateScheme, 'auto'> {
  if (/^\d{9}[\dX]$/.test(cleaned) || /^\d{9}$/.test(cleaned)) return 'isbn10'
  if (/^(978|979)\d{9,10}$/.test(cleaned)) return 'isbn13'
  if (/^\d{7,8}$/.test(cleaned)) return 'ean8'
  if (/^\d{11}$/.test(cleaned)) return 'upca'
  if (/^\d{12}$/.test(cleaned)) {
    // 12 位纯数字既可能是完整 UPC-A，也可能是待补算第 13 位校验位的 EAN-13 前缀：
    // 若符合 UPC-A 校验位则判为 UPC-A，否则按 EAN-13 补算校验位。
    return gs1CheckDigit(cleaned.slice(0, 11)) === cleaned[11] ? 'upca' : 'ean13'
  }
  if (/^\d{13}$/.test(cleaned)) return 'ean13'
  if (/^\d{14}$/.test(cleaned)) return 'gtin14'
  return 'luhn'
}

export function validateBarcode(rawCode: string, schemeInput: ValidateScheme = 'auto'): BarcodeValidationResult {
  const normalized = rawCode.replace(/[\s-]+/g, '').toUpperCase()
  if (!normalized) {
    throw new Error('码值不能为空')
  }

  const scheme = schemeInput === 'auto' ? detectScheme(normalized) : schemeInput

  if (scheme === 'isbn10') {
    if (!/^\d{9}[\dX]?$/.test(normalized)) {
      throw new Error('ISBN-10 需为 9 位数字（补算校验位）或 10 位有效码（末位可为 X）')
    }
    const base = normalized.slice(0, 9)
    const expected = isbn10CheckDigit(base)
    const hasCheck = normalized.length === 10
    const actual = hasCheck ? normalized[9] : undefined
    const valid = hasCheck ? actual === expected : false
    return {
      scheme,
      input: rawCode,
      normalized,
      valid,
      hasCheckDigit: hasCheck,
      expectedCheckDigit: expected,
      ...(actual ? { actualCheckDigit: actual } : {}),
      completedCode: `${base}${expected}`,
      message: hasCheck
        ? valid
          ? 'ISBN-10 校验通过'
          : `ISBN-10 校验失败：期望末位 ${expected}，实际 ${actual}`
        : `已补算 ISBN-10 校验位：${expected}`
    }
  }

  if (!/^\d+$/.test(normalized)) {
    throw new Error(`${scheme.toUpperCase()} 仅允许纯数字（可含横杠或空格分隔）`)
  }

  const gs1LengthMap: Partial<Record<Exclude<ValidateScheme, 'auto'>, number>> = {
    ean8: 8,
    upca: 12,
    ean13: 13,
    isbn13: 13,
    gtin14: 14
  }

  const targetLen = gs1LengthMap[scheme]
  if (targetLen) {
    if (normalized.length !== targetLen && normalized.length !== targetLen - 1) {
      throw new Error(`${scheme.toUpperCase()} 长度需为 ${targetLen - 1} 位（补算）或 ${targetLen} 位（校验）`)
    }
    if (scheme === 'isbn13' && !normalized.startsWith('978') && !normalized.startsWith('979')) {
      throw new Error('ISBN-13 必须以 978 或 979 开头')
    }
    const hasCheck = normalized.length === targetLen
    const base = hasCheck ? normalized.slice(0, -1) : normalized
    const expected = gs1CheckDigit(base)
    const actual = hasCheck ? normalized.slice(-1) : undefined
    const valid = hasCheck ? actual === expected : false
    const completedCode = `${base}${expected}`
    const region = scheme === 'ean13' || scheme === 'isbn13' ? lookupGs1Region(completedCode) : undefined
    return {
      scheme,
      input: rawCode,
      normalized,
      valid,
      hasCheckDigit: hasCheck,
      expectedCheckDigit: expected,
      ...(actual ? { actualCheckDigit: actual } : {}),
      completedCode,
      ...(region ? { region } : {}),
      message: hasCheck
        ? valid
          ? `${scheme.toUpperCase()} 校验通过`
          : `${scheme.toUpperCase()} 校验失败：期望校验位 ${expected}，实际 ${actual}`
        : `已补算 ${scheme.toUpperCase()} 校验位：${expected}`
    }
  }

  // Luhn (校验模式：按完整码检查末位；同时提供若将其视为无校验位前缀时应追加的校验位)
  if (normalized.length < 2) {
    throw new Error('Luhn 校验至少需要 2 位数字')
  }
  const base = normalized.slice(0, -1)
  const actual = normalized.slice(-1)
  const expected = luhnCheckDigit(base)
  const valid = actual === expected
  const appendDigit = luhnCheckDigit(normalized)
  return {
    scheme: 'luhn',
    input: rawCode,
    normalized,
    valid,
    hasCheckDigit: true,
    expectedCheckDigit: expected,
    actualCheckDigit: actual,
    completedCode: valid ? normalized : `${normalized}${appendDigit}`,
    message: valid
      ? 'Luhn 校验通过'
      : `Luhn 校验未通过（按完整码期望末位 ${expected}；若作为前缀补算则完整码为 ${normalized}${appendDigit}）`
  }
}

export function validateDecodedRetailCode(format: string, text: string): BarcodeValidationResult | undefined {
  const key = format.toLowerCase().replace(/[\s_-]/g, '')
  const cleaned = text.replace(/[\s-]+/g, '')
  if (!/^\d+$/.test(cleaned)) return undefined
  let scheme: Exclude<ValidateScheme, 'auto'> | undefined
  if (key === 'ean13' && cleaned.length === 13) {
    scheme = cleaned.startsWith('978') || cleaned.startsWith('979') ? 'isbn13' : 'ean13'
  } else if (key === 'ean8' && cleaned.length === 8) {
    scheme = 'ean8'
  } else if (key === 'upca' && cleaned.length === 12) {
    scheme = 'upca'
  } else if ((key === 'itf' || key === 'itf14') && cleaned.length === 14) {
    scheme = 'gtin14'
  }
  if (!scheme) return undefined
  try {
    return validateBarcode(cleaned, scheme)
  } catch {
    return undefined
  }
}
