import crypto from 'node:crypto'

export type StructuredPayloadType =
  'wifi' | 'vcard' | 'mecard' | 'totp' | 'event' | 'email' | 'sms' | 'tel' | 'geo' | 'url'

export type ParsedPayloadType = StructuredPayloadType | 'wechat_pay' | 'alipay'

export interface ParsedStructuredPayload {
  type: ParsedPayloadType
  fields: Record<string, string | boolean | number>
}

export interface BuiltQrPayload {
  payload: string
  generatedSecret?: string
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export function generateBase32Secret(byteLength = 20): string {
  const bytes = crypto.randomBytes(byteLength)
  let bits = 0
  let value = 0
  let output = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  }
  return output
}

function escapeWifiField(val: string): string {
  return val.replace(/[\r\n]+/g, ' ').replace(/([\\;,:"])/g, '\\$1')
}

function unescapeWifiField(val: string): string {
  return val.replace(/\\([\\;,:"])/g, '$1')
}

function escapeMecardField(val: string): string {
  return val.replace(/[\r\n]+/g, ' ').replace(/([\\;:,])/g, '\\$1')
}

function unescapeMecardField(val: string): string {
  return val.replace(/\\([\\;:,])/g, '$1')
}

function escapeVcardText(val: string): string {
  return val
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function unescapeVcardText(val: string): string {
  return val.replace(/\\n/gi, '\n').replace(/\\([\\;,])/g, '$1')
}

function stripLineBreaks(val: string): string {
  return val.replace(/[\r\n]+/g, ' ').trim()
}

function formatIcalDate(input: string): string {
  const cleaned = input.trim()
  if (/^\d{8}T\d{6}Z?$/.test(cleaned)) return cleaned
  const parsed = new Date(cleaned)
  if (!Number.isNaN(parsed.getTime())) {
    const pad = (n: number) => String(n).padStart(2, '0')
    return (
      `${parsed.getUTCFullYear()}${pad(parsed.getUTCMonth() + 1)}${pad(parsed.getUTCDate())}` +
      `T${pad(parsed.getUTCHours())}${pad(parsed.getUTCMinutes())}${pad(parsed.getUTCSeconds())}Z`
    )
  }
  return stripLineBreaks(cleaned)
}

export interface BuildPayloadInput {
  type: StructuredPayloadType
  // wifi
  ssid?: string
  password?: string
  encryption?: 'WPA' | 'WEP' | 'nopass'
  hidden?: boolean
  // vcard / mecard
  fullName?: string
  phone?: string
  email?: string
  org?: string
  title?: string
  url?: string
  address?: string
  // totp
  issuer?: string
  account?: string
  secret?: string
  digits?: number
  period?: number
  algorithm?: 'SHA1' | 'SHA256' | 'SHA512'
  // event
  summary?: string
  start?: string
  end?: string
  location?: string
  description?: string
  // email / sms / tel
  to?: string
  subject?: string
  body?: string
  // geo
  lat?: number
  lng?: number
  // url UTM
  utmSource?: string
  utmMedium?: string
  utmCampaign?: string
}

export function buildQrPayloadDetailed(input: BuildPayloadInput): BuiltQrPayload {
  switch (input.type) {
    case 'wifi': {
      const ssid = (input.ssid ?? '').trim()
      if (!ssid) throw new Error('Wi-Fi 负载必须提供 ssid')
      const enc = input.encryption ?? (input.password ? 'WPA' : 'nopass')
      const pass = enc === 'nopass' ? '' : (input.password ?? '')
      const hidden = input.hidden ? 'H:true;' : ''
      return {
        payload: `WIFI:T:${enc};S:${escapeWifiField(ssid)};P:${escapeWifiField(pass)};${hidden};`
      }
    }
    case 'vcard': {
      const name = (input.fullName ?? '').trim()
      if (!name) throw new Error('vCard 负载必须提供 fullName')
      const safeName = escapeVcardText(name)
      const lines = ['BEGIN:VCARD', 'VERSION:3.0', `FN:${safeName}`, `N:${safeName};;;;`]
      if (input.org?.trim()) lines.push(`ORG:${escapeVcardText(input.org.trim())}`)
      if (input.title?.trim()) lines.push(`TITLE:${escapeVcardText(input.title.trim())}`)
      if (input.phone?.trim()) lines.push(`TEL;TYPE=CELL:${stripLineBreaks(input.phone)}`)
      if (input.email?.trim()) lines.push(`EMAIL:${stripLineBreaks(input.email)}`)
      if (input.url?.trim()) lines.push(`URL:${stripLineBreaks(input.url)}`)
      if (input.address?.trim()) lines.push(`ADR:;;${escapeVcardText(input.address.trim())};;;;`)
      lines.push('END:VCARD')
      return { payload: lines.join('\n') }
    }
    case 'mecard': {
      const name = (input.fullName ?? '').trim()
      if (!name) throw new Error('MECARD 负载必须提供 fullName')
      const parts = [`N:${escapeMecardField(name)}`]
      if (input.phone?.trim()) parts.push(`TEL:${escapeMecardField(input.phone.trim())}`)
      if (input.email?.trim()) parts.push(`EMAIL:${escapeMecardField(input.email.trim())}`)
      if (input.org?.trim()) parts.push(`ORG:${escapeMecardField(input.org.trim())}`)
      if (input.url?.trim()) parts.push(`URL:${escapeMecardField(input.url.trim())}`)
      if (input.address?.trim()) parts.push(`ADR:${escapeMecardField(input.address.trim())}`)
      return { payload: `MECARD:${parts.join(';')};;` }
    }
    case 'totp': {
      const account = (input.account ?? '').trim()
      if (!account) throw new Error('TOTP 负载必须提供 account')
      let secret = (input.secret ?? '').replace(/[\s-]+/g, '').toUpperCase()
      let generatedSecret: string | undefined
      if (!secret) {
        secret = generateBase32Secret(20)
        generatedSecret = secret
      } else if (!/^[A-Z2-7]{8,}=*$/.test(secret)) {
        throw new Error('TOTP secret 必须为合法的 Base32 字符串（仅包含 A-Z 与 2-7，长度不少于 8 位）')
      }
      const issuer = (input.issuer ?? '').trim()
      const label = issuer
        ? `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`
        : encodeURIComponent(account)
      const params = new URLSearchParams({ secret })
      if (issuer) params.set('issuer', issuer)
      if (input.algorithm && input.algorithm !== 'SHA1') params.set('algorithm', input.algorithm)
      if (input.digits && input.digits !== 6) params.set('digits', String(input.digits))
      if (input.period && input.period !== 30) params.set('period', String(input.period))
      return {
        payload: `otpauth://totp/${label}?${params.toString()}`,
        ...(generatedSecret ? { generatedSecret } : {})
      }
    }
    case 'event': {
      const summary = (input.summary ?? '').trim()
      const start = (input.start ?? '').trim()
      if (!summary || !start) throw new Error('日历事件负载必须提供 summary 与 start')
      const lines = ['BEGIN:VEVENT', `SUMMARY:${escapeVcardText(summary)}`, `DTSTART:${formatIcalDate(start)}`]
      if (input.end?.trim()) lines.push(`DTEND:${formatIcalDate(input.end)}`)
      if (input.location?.trim()) lines.push(`LOCATION:${escapeVcardText(input.location.trim())}`)
      if (input.description?.trim()) lines.push(`DESCRIPTION:${escapeVcardText(input.description.trim())}`)
      lines.push('END:VEVENT')
      return { payload: lines.join('\n') }
    }
    case 'email': {
      const to = stripLineBreaks(input.to ?? input.email ?? '')
      if (!to) throw new Error('邮件负载必须提供 to 或 email')
      const params = new URLSearchParams()
      if (input.subject?.trim()) params.set('subject', input.subject.trim())
      if (input.body?.trim()) params.set('body', input.body.trim())
      const qs = params.toString()
      return { payload: qs ? `mailto:${to}?${qs}` : `mailto:${to}` }
    }
    case 'sms': {
      const phone = stripLineBreaks(input.phone ?? input.to ?? '')
      if (!phone) throw new Error('短信负载必须提供 phone')
      return { payload: input.body?.trim() ? `smsto:${phone}:${input.body.trim()}` : `smsto:${phone}` }
    }
    case 'tel': {
      const phone = stripLineBreaks(input.phone ?? input.to ?? '')
      if (!phone) throw new Error('电话负载必须提供 phone')
      return { payload: `tel:${phone}` }
    }
    case 'geo': {
      if (typeof input.lat !== 'number' || typeof input.lng !== 'number') {
        throw new Error('地理位置负载必须提供 lat 与 lng')
      }
      return { payload: `geo:${input.lat},${input.lng}` }
    }
    case 'url': {
      const raw = (input.url ?? '').trim()
      if (!raw) throw new Error('URL 负载必须提供 url')
      let parsed: URL
      try {
        parsed = new URL(raw)
      } catch {
        throw new Error(`无效的 URL：${raw}`)
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`URL 仅支持 http:// 或 https:// 协议，当前为 ${parsed.protocol}`)
      }
      if (input.utmSource?.trim()) parsed.searchParams.set('utm_source', input.utmSource.trim())
      if (input.utmMedium?.trim()) parsed.searchParams.set('utm_medium', input.utmMedium.trim())
      if (input.utmCampaign?.trim()) parsed.searchParams.set('utm_campaign', input.utmCampaign.trim())
      return { payload: parsed.toString() }
    }
  }
}

export function buildQrPayload(input: BuildPayloadInput): string {
  return buildQrPayloadDetailed(input).payload
}

export function parseStructuredPayload(rawText: string): ParsedStructuredPayload | undefined {
  const text = rawText.trim()
  if (!text) return undefined

  // Wi-Fi
  if (/^WIFI:/i.test(text)) {
    const body = text.slice(5)
    const fields: Record<string, string | boolean> = {}
    const tokenRe = /([A-Z]):((?:\\.|[^;])*)(?:;|$)/gi
    let match: RegExpExecArray | null
    while ((match = tokenRe.exec(body)) !== null) {
      const k = (match[1] ?? '').toUpperCase()
      const v = unescapeWifiField(match[2] ?? '')
      if (k === 'S') fields.ssid = v
      else if (k === 'P') fields.password = v
      else if (k === 'T') fields.encryption = v
      else if (k === 'H') fields.hidden = v.toLowerCase() === 'true'
    }
    return { type: 'wifi', fields }
  }

  // MECARD
  if (/^MECARD:/i.test(text)) {
    const body = text.slice(7)
    const fields: Record<string, string> = {}
    const tokenRe = /([A-Z]+):((?:\\.|[^;])*)(?:;|$)/gi
    let match: RegExpExecArray | null
    while ((match = tokenRe.exec(body)) !== null) {
      const k = (match[1] ?? '').toUpperCase()
      const v = unescapeMecardField(match[2] ?? '').trim()
      if (!v) continue
      if (k === 'N') fields.fullName = v
      else if (k === 'TEL') fields.phone = v
      else if (k === 'EMAIL') fields.email = v
      else if (k === 'ORG') fields.org = v
      else if (k === 'URL') fields.url = v
      else if (k === 'ADR') fields.address = v
    }
    return { type: 'mecard', fields }
  }

  // MATMSG (email)
  if (/^MATMSG:/i.test(text)) {
    const body = text.slice(7)
    const fields: Record<string, string> = {}
    const tokenRe = /([A-Z]+):((?:\\.|[^;])*)(?:;|$)/gi
    let match: RegExpExecArray | null
    while ((match = tokenRe.exec(body)) !== null) {
      const k = (match[1] ?? '').toUpperCase()
      const v = unescapeMecardField(match[2] ?? '').trim()
      if (!v) continue
      if (k === 'TO') fields.to = v
      else if (k === 'SUB') fields.subject = v
      else if (k === 'BODY') fields.body = v
    }
    return { type: 'email', fields }
  }

  // TOTP / HOTP
  if (/^otpauth:\/\//i.test(text)) {
    try {
      const u = new URL(text)
      const label = decodeURIComponent(u.pathname.replace(/^\/+/, ''))
      const fields: Record<string, string | number> = {
        otpType: u.host,
        label
      }
      const issuer = u.searchParams.get('issuer')
      const secret = u.searchParams.get('secret')
      const digits = u.searchParams.get('digits')
      const period = u.searchParams.get('period')
      const algorithm = u.searchParams.get('algorithm')
      if (issuer) fields.issuer = issuer
      if (secret) fields.secret = secret
      if (digits) fields.digits = Number(digits)
      if (period) fields.period = Number(period)
      if (algorithm) fields.algorithm = algorithm
      return { type: 'totp', fields }
    } catch {
      return undefined
    }
  }

  // vCard
  if (/^BEGIN:VCARD/i.test(text)) {
    const fields: Record<string, string> = {}
    for (const line of text.split(/\r?\n/)) {
      const idx = line.indexOf(':')
      if (idx <= 0) continue
      const key = line.slice(0, idx).split(';')[0]?.toUpperCase()
      const val = line.slice(idx + 1).trim()
      if (!val) continue
      if (key === 'FN') fields.fullName = unescapeVcardText(val)
      else if (key === 'TEL') fields.phone = val
      else if (key === 'EMAIL') fields.email = val
      else if (key === 'ORG') fields.org = unescapeVcardText(val)
      else if (key === 'TITLE') fields.title = unescapeVcardText(val)
      else if (key === 'URL') fields.url = val
      else if (key === 'ADR') {
        const cleanedAddr = val
          .split(';')
          .map((s) => unescapeVcardText(s).trim())
          .filter(Boolean)
          .join(', ')
        if (cleanedAddr) fields.address = cleanedAddr
      }
    }
    return { type: 'vcard', fields }
  }

  // iCalendar Event (standalone VEVENT or wrapped in VCALENDAR)
  if (/^BEGIN:V(?:EVENT|CALENDAR)/i.test(text) && /BEGIN:VEVENT/i.test(text)) {
    const fields: Record<string, string> = {}
    for (const line of text.split(/\r?\n/)) {
      const idx = line.indexOf(':')
      if (idx <= 0) continue
      const key = line.slice(0, idx).split(';')[0]?.toUpperCase()
      const val = line.slice(idx + 1).trim()
      if (!val) continue
      if (key === 'SUMMARY') fields.summary = unescapeVcardText(val)
      else if (key === 'DTSTART') fields.start = val
      else if (key === 'DTEND') fields.end = val
      else if (key === 'LOCATION') fields.location = unescapeVcardText(val)
      else if (key === 'DESCRIPTION') fields.description = unescapeVcardText(val)
    }
    return { type: 'event', fields }
  }

  // WeChat Pay QR
  if (/^wxp:\/\//i.test(text)) {
    return { type: 'wechat_pay', fields: { scheme: 'wxp', raw: text } }
  }

  // mailto:
  if (/^mailto:/i.test(text)) {
    try {
      const u = new URL(text)
      const fields: Record<string, string> = { to: decodeURIComponent(u.pathname) }
      const subject = u.searchParams.get('subject')
      const body = u.searchParams.get('body')
      if (subject) fields.subject = subject
      if (body) fields.body = body
      return { type: 'email', fields }
    } catch {
      return undefined
    }
  }

  // smsto: / sms:
  if (/^smsto?:/i.test(text)) {
    const rest = text.replace(/^smsto?:/i, '')
    const colon = rest.indexOf(':')
    const fields: Record<string, string> =
      colon >= 0 ? { phone: rest.slice(0, colon), body: rest.slice(colon + 1) } : { phone: rest }
    return { type: 'sms', fields }
  }

  // tel:
  if (/^tel:/i.test(text)) {
    return { type: 'tel', fields: { phone: text.slice(4) } }
  }

  // geo:
  const geoMatch = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/i.exec(text)
  if (geoMatch) {
    return {
      type: 'geo',
      fields: { lat: Number(geoMatch[1]), lng: Number(geoMatch[2]) }
    }
  }

  // http / https URL (including Alipay QR detection)
  if (/^https?:\/\//i.test(text)) {
    try {
      const u = new URL(text)
      if (u.hostname.toLowerCase() === 'qr.alipay.com') {
        return {
          type: 'alipay',
          fields: {
            host: u.host,
            code: u.pathname.replace(/^\/+/, ''),
            href: u.href
          }
        }
      }
      return {
        type: 'url',
        fields: { host: u.host, pathname: u.pathname, href: u.href }
      }
    } catch {
      return undefined
    }
  }

  return undefined
}
