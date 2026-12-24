import type http from 'node:http'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

const MAX_BODY_BYTES = 1_000_000

export async function readBody(req: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
    bytes += buf.byteLength
    if (bytes > maxBytes) {
      const mb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10
      throw new HttpError(413, `请求体过大（上限 ${mb}MB）`)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** 安全解码 URL 路径参数，非法百分号编码转为 400 而非 500。 */
export function decodePathParam(raw: string | undefined, label = '路径参数'): string {
  try {
    return decodeURIComponent(raw ?? '')
  } catch {
    throw new HttpError(400, `非法的${label}编码`)
  }
}

/** 限制查询参数 limit 在合法区间内，防止 NaN / 负值 / 过大查询。 */
export function clampLimit(raw: string | null, fallback = 200, min = 1, max = 2000): number {
  if (raw === null || raw.trim() === '') return fallback
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

/** Parse a JSON body, mapping syntax errors to 400 instead of a blanket 500. */
export async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<T> {
  const text = await readBody(req, maxBytes)
  if (!text.trim()) return {} as T
  try {
    return JSON.parse(text) as T
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON')
  }
}
