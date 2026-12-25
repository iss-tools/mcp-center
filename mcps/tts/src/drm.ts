import { randomBytes } from 'node:crypto'

export const EDGE_BASE_URL = 'speech.platform.bing.com/consumer/speech/synthesize/readaloud'
export const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
export const EDGE_WSS_URL = `wss://${EDGE_BASE_URL}/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}`
export const EDGE_VOICE_LIST_URL = `https://${EDGE_BASE_URL}/voices/list?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}`

export const CHROMIUM_FULL_VERSION = '143.0.3650.75'
export const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split('.')[0]!
export const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`

export const TICKS_PER_SECOND = 10_000_000
export const MP3_48K_BITRATE_BPS = 48_000
export const MP3_96K_BITRATE_BPS = 96_000

const WIN_EPOCH = 11_644_473_600

export function buildBaseHeaders(): Record<string, string> {
  return {
    'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`,
    'Accept-Encoding': 'gzip, deflate, br',
    'Accept-Language': 'en-US,en;q=0.9'
  }
}

export function generateMuid(): string {
  return randomBytes(16).toString('hex').toUpperCase()
}

export function buildWssHeaders(): Record<string, string> {
  return {
    ...buildBaseHeaders(),
    Pragma: 'no-cache',
    'Cache-Control': 'no-cache',
    Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
    Cookie: `muid=${generateMuid()};`
  }
}

export function buildVoiceHeaders(): Record<string, string> {
  return {
    ...buildBaseHeaders(),
    Authority: 'speech.platform.bing.com',
    'Sec-CH-UA': `" Not;A Brand";v="99", "Microsoft Edge";v="${CHROMIUM_MAJOR_VERSION}", "Chromium";v="${CHROMIUM_MAJOR_VERSION}"`,
    'Sec-CH-UA-Mobile': '?0',
    Accept: '*/*',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
    Cookie: `muid=${generateMuid()};`
  }
}

const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
] as const

const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2
] as const

const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6, 0xf0c31573,
  0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564
] as const

const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
] as const

const SHA256_ADJUSTMENT = 0xc9dc06a7
const SHA256_BLOCK_CONSTANTS = [
  ...SHA256_ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...SHA256_ROUND_CONSTANTS.slice(15)
] as const

const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0

const CS64_COEFFICIENTS: ReadonlyArray<readonly [number, number]> = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167]
]

const CS64_FACTOR = 0x82893933
const CS64_ADJUSTMENT0 = 0xf2f90b1a
const CS64_ADJUSTMENT1 = 0x0b1a0000

function rotr(value: number, bits: number): number {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0
}

function rol16(value: number): number {
  return ((value << 16) | (value >>> 16)) >>> 0
}

function sigma0(value: number): number {
  return (rotr(value, 7) ^ rotr(value, 18) ^ (value >>> 3)) >>> 0
}

function sigma1(value: number): number {
  return (rotr(value, 17) ^ rotr(value, 19) ^ (value >>> 10)) >>> 0
}

function bigSigma0(value: number): number {
  return (rotr(value, 2) ^ rotr(value, 13) ^ rotr(value, 22)) >>> 0
}

function bigSigma1(value: number): number {
  return (rotr(value, 6) ^ rotr(value, 11) ^ rotr(value, 25)) >>> 0
}

function wordsLe4Even(data: Buffer): number[] {
  const padLen = (4 - (data.length % 4)) % 4
  const padded = padLen > 0 ? Buffer.concat([data, Buffer.alloc(padLen)]) : data
  if (padded.length === 0) return []
  const words: number[] = []
  for (let offset = 0; offset < padded.length; offset += 4) {
    words.push(padded.readUInt32LE(offset))
  }
  if (words.length % 2 !== 0) words.push(0)
  return words
}

function sha256Rounds(state: readonly number[], words: readonly number[], firstRound = 0): number[] {
  let a = state[0]!
  let b = state[1]!
  let c = state[2]!
  let d = state[3]!
  let e = state[4]!
  let f = state[5]!
  let g = state[6]!
  let h = state[7]!
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS

  for (let index = firstRound; index < 64; index += 1) {
    const t1 = (h + bigSigma1(e) + ((g ^ (e & (f ^ g))) >>> 0) + constants[index]! + words[index]!) >>> 0
    const t2 = (bigSigma0(a) + (((a & b) | (c & (a | b))) >>> 0)) >>> 0
    h = g
    g = f
    f = e
    e = (d + t1) >>> 0
    d = c
    c = b
    b = a
    a = (t1 + t2) >>> 0
  }
  return [a, b, c, d, e, f, g, h]
}

function expandSha256Schedule(words: number[], firstWord = 16): void {
  for (let index = firstWord; index < 64; index += 1) {
    const s1 = sigma1(words[index - 2]!)
    const s0 = sigma0(words[index - 15]!)
    words.push((s1 + words[index - 7]! + s0 + words[index - 16]!) >>> 0)
  }
}

function sha256Init(data7: Buffer): number[] {
  const words = new Array<number>(14).fill(0)
  words.push(((data7[0]! << 16) | (data7[1]! << 8) | data7[2]!) >>> 0)
  words.push(data7.readUInt32BE(3))

  for (let index = 16; index < 30; index += 1) {
    let value = SHA256_SCHEDULE[index - 16]!
    if (index - 2 >= 14) {
      const s1 = sigma1(words[index - 2]!)
      value = (value + (index === 16 ? (s1 ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0 : s1)) >>> 0
    }
    if (index - 7 >= 14) {
      value = (value + words[index - 7]!) >>> 0
    }
    if (index - 15 >= 14) {
      const s0 = sigma0(words[index - 15]!)
      value = (value + (index === 29 ? (s0 ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0 : s0)) >>> 0
    }
    words.push(value >>> 0)
  }

  words.push(
    (sigma1(words[28]!) +
      words[23]! +
      sigma0(words[15]!) +
      words[14]! +
      SHA256_ADJUSTMENT -
      SHA256_ROUND_CONSTANTS[14]!) >>>
      0
  )
  expandSha256Schedule(words, 31)
  const working = sha256Rounds(SHA256_STATE, words, 14)
  return SHA256_INITIAL.map((x, idx) => (x + working[idx]!) >>> 0)
}

function sha256Digest(data: Buffer): Buffer {
  if (data.length < 7) {
    throw new Error('Token salt must contain at least seven bytes')
  }
  const length = 57 + data.length
  const zeroPad = (((55 - length) % 64) + 64) % 64
  const lenBuf = Buffer.alloc(8)
  lenBuf.writeBigUInt64BE(BigInt(length) * 8n, 0)
  const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), Buffer.alloc(zeroPad), lenBuf])

  let state = sha256Init(data.subarray(0, 7))
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words: number[] = []
    for (let i = 0; i < 16; i += 1) {
      words.push(padded.readUInt32BE(offset + i * 4))
    }
    expandSha256Schedule(words)
    const working = sha256Rounds(state, words)
    state = state.map((x, idx) => (x + working[idx]!) >>> 0)
  }

  const out = Buffer.alloc(32)
  for (let i = 0; i < 8; i += 1) {
    out.writeUInt32BE(state[i]!, i * 4)
  }
  return out
}

function cs64Digest(data: Buffer, digest: Buffer): [number, number] {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0
  const factors: readonly [number, number] = [Math.imul(keyA, CS64_FACTOR) >>> 0, Math.imul(keyB, CS64_FACTOR) >>> 0]

  const terms: number[] = CS64_COEFFICIENTS.map(([coeff], idx) => Math.imul(coeff, factors[idx % 2]!) >>> 0)
  const offsets: number[] = CS64_COEFFICIENTS.map(([, offset]) => offset >>> 0)

  const words = wordsLe4Even(Buffer.concat([Buffer.from([0]), data]))
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!
    let term = Math.imul(word, index % 2 === 0 ? keyA : keyB) >>> 0
    let offset = Math.imul(rol16(word), index % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0
    if (index === 0) {
      term = (term + (Math.imul(CS64_ADJUSTMENT0, factors[0]) >>> 0)) >>> 0
      offset = (offset + CS64_ADJUSTMENT1) >>> 0
    }
    terms.push(term)
    offsets.push(offset)
  }

  let swapAcc = 0
  let swapLast = 0
  let state = 0
  let acc = 0

  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index]!
    const y = terms[index + 1]!

    let t = rol16((offsets[index]! + x) >>> 0)
    let q = Math.imul(t, 0x76f50f34) >>> 0
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0

    t = rol16((offsets[index + 1]! + y) >>> 0)
    q = Math.imul(t, 0x1881ce3c) >>> 0
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0
    swapAcc = (swapAcc + swapLast) >>> 0

    state = (Math.imul(state, keyA) + x) >>> 0
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0
    acc = (acc + state) >>> 0

    t = (Math.imul(state, keyB) + y) >>> 0
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0
    acc = (acc + state) >>> 0
  }

  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0]
}

export function generateSecMsGecV2(unixTimestampSeconds: number): string {
  let ticks = Math.floor(unixTimestampSeconds) + WIN_EPOCH
  ticks -= ticks % 300
  const tickStr = `${BigInt(ticks) * 10_000_000n}`
  const data = Buffer.from(`${tickStr}${TRUSTED_CLIENT_TOKEN}`, 'ascii')
  const digest = sha256Digest(data)
  const [w0, w1] = cs64Digest(data, digest)
  const cs64Buf = Buffer.alloc(8)
  cs64Buf.writeUInt32LE(w0, 0)
  cs64Buf.writeUInt32LE(w1, 4)
  return `${cs64Buf.toString('hex').toUpperCase()}-${digest.toString('hex').toUpperCase()}`
}

export class EdgeDrm {
  clockSkewSeconds = 0

  constructor(private readonly now: () => number = () => Date.now()) {}

  getUnixTimestamp(): number {
    return this.now() / 1000 + this.clockSkewSeconds
  }

  generateToken(unixTimestampSeconds?: number): string {
    return generateSecMsGecV2(unixTimestampSeconds ?? this.getUnixTimestamp())
  }

  adjustFromDateHeader(dateHeader: string | null | undefined): boolean {
    if (!dateHeader) return false
    const parsedMs = Date.parse(dateHeader)
    if (!Number.isFinite(parsedMs)) return false
    const serverSec = parsedMs / 1000
    const clientSec = this.getUnixTimestamp()
    const skew = serverSec - clientSec
    if (!Number.isFinite(skew)) return false
    this.clockSkewSeconds += skew
    return true
  }
}
