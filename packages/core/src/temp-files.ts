import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_TEMP_STORAGE_CONFIG, type TempStorageConfig, type TempStorageStats } from '@iss-ai/mcp-center-shared'
import { centerHome } from '@iss-ai/mcp-center-shared/node'

export type TempFileBucket = 'uploads' | 'artifacts'

export interface TempFileEntry {
  id: string
  bucket: TempFileBucket
  /** Relative path inside bucket directory (for files owned by the store) or basename for reference. */
  storedName: string
  /** Absolute path on disk where the file lives. */
  filePath: string
  /** True if the store owns and may delete `filePath` on expiry / eviction. */
  owned: boolean
  originalName: string
  mimeType: string
  size: number
  createdAt: string
  expiresAt: string
  lastAccessAt: string
  source?: string
}

export interface TempFileResult {
  fileId: string
  bucket: TempFileBucket
  originalName: string
  mimeType: string
  size: number
  downloadUrl: string
  expiresAt: string
}

export interface TempFileCleanupReport {
  removedExpired: number
  removedEvicted: number
  removedOrphans: number
  freedBytes: number
  remainingCount: number
  remainingBytes: number
  cleanedAt: string
}

export interface SaveTempFileInput {
  data: Buffer
  filename?: string
  mimeType?: string
  ttlMs?: number
  source?: string
}

export interface RegisterExistingFileOptions {
  bucket?: TempFileBucket
  originalName?: string
  mimeType?: string
  ttlMs?: number
  source?: string
  /** If true, copy into the bucket directory instead of referencing the original file path. */
  copy?: boolean
}

export interface TempFileStoreOptions {
  config: () => TempStorageConfig
  publicOrigin: () => string
  /** Optional path prefix prepended to `/files/:id` (e.g. `/c/<channel>` for multi-room relays). */
  downloadPathPrefix?: () => string
  /** Signing secret getter; falls back to a persisted random secret. */
  secret?: () => string
  onLog?: (message: string, level?: 'info' | 'warn' | 'error') => void
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.zip': 'application/zip'
}

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
  'application/pdf': '.pdf',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/wav': '.wav',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac',
  'audio/flac': '.flac',
  'audio/webm': '.webm',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'text/html': '.html',
  'text/vtt': '.vtt',
  'application/json': '.json',
  'application/zip': '.zip'
}

const ID_PATTERN = /^[a-f0-9]{16,32}$/

export class TempFileSizeError extends Error {
  readonly status = 413
  constructor(message: string) {
    super(message)
    this.name = 'TempFileSizeError'
  }
}

export function guessMimeType(filePathOrName: string): string {
  const ext = path.extname(filePathOrName).toLowerCase()
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

function sanitizeFilename(raw: string | undefined, fallbackMime?: string): string {
  const base = raw ? path.basename(raw).trim() : ''
  const cleaned = Array.from(base)
    .map((ch) => (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f || '"\\/:*?<>|'.includes(ch) ? '_' : ch))
    .join('')
    .replace(/\s+/g, '_')
    .slice(0, 120)
  if (cleaned && cleaned !== '.' && cleaned !== '..') {
    if (path.extname(cleaned)) return cleaned
    const mimeKey = (fallbackMime ?? '').split(';')[0].trim().toLowerCase()
    const ext = EXT_BY_MIME[mimeKey]
    return ext ? `${cleaned}${ext}` : cleaned
  }
  const mimeKey = (fallbackMime ?? '').split(';')[0].trim().toLowerCase()
  const ext = EXT_BY_MIME[mimeKey] ?? '.bin'
  return `file${ext}`
}

function safeExt(filename: string, mimeType: string): string {
  const ext = path.extname(filename).toLowerCase()
  if (/^\.[a-z0-9]{1,10}$/.test(ext)) return ext
  const mimeKey = mimeType.split(';')[0].trim().toLowerCase()
  return EXT_BY_MIME[mimeKey] ?? '.bin'
}

export function resolveTempDir(config?: Partial<TempStorageConfig>): string {
  const custom = config?.dir?.trim()
  if (custom) return path.resolve(custom)
  return path.join(centerHome(), 'temp')
}

export class TempFileStore {
  private entries = new Map<string, TempFileEntry>()
  private loaded = false
  private loadedDir = ''
  private timer: NodeJS.Timeout | null = null
  private lastCleanupAt?: string
  private dirty = false
  private lastPersistAt = 0
  private persistedSecret?: string
  private persistedSecretDir = ''

  constructor(private readonly options: TempFileStoreOptions) {}

  get config(): TempStorageConfig {
    return { ...DEFAULT_TEMP_STORAGE_CONFIG, ...(this.options.config() ?? {}) }
  }

  get enabled(): boolean {
    return this.config.enabled !== false
  }

  get rootDir(): string {
    return resolveTempDir(this.config)
  }

  private bucketDir(bucket: TempFileBucket): string {
    return path.join(this.rootDir, bucket)
  }

  private manifestPath(): string {
    return path.join(this.rootDir, 'manifest.json')
  }

  private secretPath(): string {
    return path.join(this.rootDir, 'secret.key')
  }

  private signingSecret(): string {
    const provided = this.options.secret?.()
    if (provided && provided.trim().length >= 8) return provided.trim()
    const dir = this.rootDir
    if (this.persistedSecret && this.persistedSecretDir === dir) {
      return this.persistedSecret
    }
    const file = this.secretPath()
    try {
      if (fs.existsSync(file)) {
        const existing = fs.readFileSync(file, 'utf8').trim()
        if (existing.length >= 16) {
          this.persistedSecret = existing
          this.persistedSecretDir = dir
          return existing
        }
      }
    } catch {
      // fall through to generate a new secret
    }
    const generated = crypto.randomBytes(32).toString('hex')
    this.persistedSecret = generated
    this.persistedSecretDir = dir
    try {
      this.ensureDirs()
      fs.writeFileSync(file, `${generated}\n`, { mode: 0o600 })
    } catch {
      // keep in-memory secret if disk write fails
    }
    return generated
  }

  private ensureDirs(): void {
    fs.mkdirSync(this.bucketDir('uploads'), { recursive: true, mode: 0o700 })
    fs.mkdirSync(this.bucketDir('artifacts'), { recursive: true, mode: 0o700 })
  }

  private ensureLoaded(): void {
    const dir = this.rootDir
    if (this.loaded && this.loadedDir === dir) return
    this.loaded = true
    this.loadedDir = dir
    this.entries.clear()
    const file = this.manifestPath()
    if (!fs.existsSync(file)) return
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        entries?: TempFileEntry[]
        lastCleanupAt?: string
      }
      if (typeof raw.lastCleanupAt === 'string') {
        this.lastCleanupAt = raw.lastCleanupAt
      }
      if (Array.isArray(raw.entries)) {
        for (const item of raw.entries) {
          if (item && typeof item.id === 'string' && ID_PATTERN.test(item.id) && typeof item.filePath === 'string') {
            this.entries.set(item.id, item)
          }
        }
      }
    } catch {
      // ignore corrupt manifest and start fresh
    }
  }

  private persist(): void {
    try {
      this.ensureDirs()
      const file = this.manifestPath()
      const tmp = `${file}.${process.pid}.tmp`
      const payload = {
        version: 1,
        lastCleanupAt: this.lastCleanupAt,
        entries: Array.from(this.entries.values())
      }
      fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 })
      fs.renameSync(tmp, file)
      this.dirty = false
      this.lastPersistAt = Date.now()
    } catch (error) {
      this.options.onLog?.(`临时文件索引保存失败：${error instanceof Error ? error.message : String(error)}`, 'warn')
    }
  }

  start(): void {
    this.stop()
    if (!this.enabled) return
    this.ensureLoaded()
    this.cleanup()
    const interval = Math.max(60_000, this.config.cleanupIntervalMs)
    this.timer = setInterval(() => {
      try {
        this.cleanup()
      } catch {
        // best effort periodic cleanup
      }
    }, interval)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.dirty) {
      this.persist()
    }
  }

  reloadConfig(): void {
    this.ensureLoaded()
    this.start()
  }

  signToken(id: string, expMs: number): string {
    return crypto.createHmac('sha256', this.signingSecret()).update(`${id}:${expMs}`).digest('base64url')
  }

  verifyToken(id: string, expRaw: string | null, sigRaw: string | null): { valid: boolean; reason?: string } {
    if (!ID_PATTERN.test(id)) return { valid: false, reason: 'invalid_id' }
    if (!expRaw || !sigRaw) return { valid: false, reason: 'missing_signature' }
    const expMs = Number(expRaw)
    if (!Number.isSafeInteger(expMs) || expMs <= 0) return { valid: false, reason: 'invalid_exp' }
    if (Date.now() > expMs) return { valid: false, reason: 'expired' }
    const expected = this.signToken(id, expMs)
    const a = Buffer.from(sigRaw, 'utf8')
    const b = Buffer.from(expected, 'utf8')
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { valid: false, reason: 'bad_signature' }
    }
    return { valid: true }
  }

  buildDownloadUrl(entry: TempFileEntry): string {
    const expMs = Date.parse(entry.expiresAt)
    const sig = this.signToken(entry.id, expMs)
    const origin = this.options.publicOrigin().replace(/\/+$/, '')
    const rawPrefix = this.options.downloadPathPrefix?.().trim() ?? ''
    const prefix = rawPrefix ? `/${rawPrefix.replace(/^\/+|\/+$/g, '')}` : ''
    const query = `exp=${expMs}&sig=${encodeURIComponent(sig)}`
    return origin ? `${origin}${prefix}/files/${entry.id}?${query}` : `${prefix}/files/${entry.id}?${query}`
  }

  private toResult(entry: TempFileEntry): TempFileResult {
    return {
      fileId: entry.id,
      bucket: entry.bucket,
      originalName: entry.originalName,
      mimeType: entry.mimeType,
      size: entry.size,
      downloadUrl: this.buildDownloadUrl(entry),
      expiresAt: entry.expiresAt
    }
  }

  private enforceCapacity(): { removedEvicted: number; freedBytes: number } {
    const cfg = this.config
    if (cfg.maxTotalBytes <= 0) return { removedEvicted: 0, freedBytes: 0 }
    let total = 0
    const ownedEntries: TempFileEntry[] = []
    for (const entry of this.entries.values()) {
      if (entry.owned) {
        total += entry.size
        ownedEntries.push(entry)
      }
    }
    if (total <= cfg.maxTotalBytes) return { removedEvicted: 0, freedBytes: 0 }

    ownedEntries.sort((a, b) => Date.parse(a.lastAccessAt || a.createdAt) - Date.parse(b.lastAccessAt || b.createdAt))
    let removedEvicted = 0
    let freedBytes = 0
    for (const entry of ownedEntries) {
      if (total <= cfg.maxTotalBytes) break
      if (this.deleteEntryFile(entry)) {
        freedBytes += entry.size
        removedEvicted += 1
      }
      total -= entry.size
      this.entries.delete(entry.id)
    }
    return { removedEvicted, freedBytes }
  }

  private deleteEntryFile(entry: TempFileEntry): boolean {
    if (!entry.owned) return false
    try {
      if (fs.existsSync(entry.filePath)) {
        fs.unlinkSync(entry.filePath)
        return true
      }
    } catch {
      // ignore unlink error
    }
    return false
  }

  saveUpload(input: SaveTempFileInput): TempFileResult {
    return this.saveBuffer('uploads', input)
  }

  saveArtifact(input: SaveTempFileInput): TempFileResult {
    return this.saveBuffer('artifacts', input)
  }

  private saveBuffer(bucket: TempFileBucket, input: SaveTempFileInput): TempFileResult {
    this.ensureLoaded()
    this.ensureDirs()
    const cfg = this.config
    const size = input.data.byteLength

    if (bucket === 'uploads' && cfg.maxUploadBytes > 0 && size > cfg.maxUploadBytes) {
      const limitMb = Math.round((cfg.maxUploadBytes / (1024 * 1024)) * 10) / 10
      throw new TempFileSizeError(`上传文件超过大小限制（上限 ${limitMb} MB）`)
    }

    const mimeType = input.mimeType?.trim() || guessMimeType(input.filename ?? '')
    const originalName = sanitizeFilename(input.filename, mimeType)
    const id = crypto.randomBytes(12).toString('hex')
    const storedName = `${id}${safeExt(originalName, mimeType)}`
    const filePath = path.join(this.bucketDir(bucket), storedName)
    fs.writeFileSync(filePath, input.data, { mode: 0o600 })

    const now = Date.now()
    const defaultTtl = bucket === 'uploads' ? cfg.uploadTtlMs : cfg.artifactTtlMs
    const ttlMs = Math.max(60_000, input.ttlMs ?? defaultTtl)
    const entry: TempFileEntry = {
      id,
      bucket,
      storedName,
      filePath,
      owned: true,
      originalName,
      mimeType,
      size,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      lastAccessAt: new Date(now).toISOString(),
      ...(input.source ? { source: input.source } : {})
    }
    this.entries.set(id, entry)
    this.enforceCapacity()
    this.persist()
    return this.toResult(entry)
  }

  registerExistingFile(filePath: string, opts: RegisterExistingFileOptions = {}): TempFileResult {
    this.ensureLoaded()
    this.ensureDirs()
    const resolved = path.resolve(filePath)
    const stat = fs.statSync(resolved)
    if (!stat.isFile()) throw new Error(`路径不是文件：${resolved}`)

    const cfg = this.config
    const bucket: TempFileBucket = opts.bucket ?? 'artifacts'
    const mimeType = opts.mimeType?.trim() || guessMimeType(opts.originalName ?? resolved)
    const originalName = sanitizeFilename(opts.originalName ?? path.basename(resolved), mimeType)
    const now = Date.now()
    const defaultTtl = bucket === 'uploads' ? cfg.uploadTtlMs : cfg.artifactTtlMs
    const ttlMs = Math.max(60_000, opts.ttlMs ?? defaultTtl)

    // Reuse existing non-owned entry pointing to the same file path to avoid manifest bloat.
    if (!opts.copy) {
      for (const existing of this.entries.values()) {
        if (!existing.owned && existing.filePath === resolved && existing.bucket === bucket) {
          existing.size = stat.size
          existing.mimeType = mimeType
          existing.originalName = originalName
          existing.lastAccessAt = new Date(now).toISOString()
          existing.expiresAt = new Date(now + ttlMs).toISOString()
          this.persist()
          return this.toResult(existing)
        }
      }
    }

    const id = crypto.randomBytes(12).toString('hex')
    let targetPath = resolved
    let storedName = path.basename(resolved)
    let owned = false

    if (opts.copy) {
      storedName = `${id}${safeExt(originalName, mimeType)}`
      targetPath = path.join(this.bucketDir(bucket), storedName)
      fs.copyFileSync(resolved, targetPath)
      owned = true
    }

    const entry: TempFileEntry = {
      id,
      bucket,
      storedName,
      filePath: targetPath,
      owned,
      originalName,
      mimeType,
      size: stat.size,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMs).toISOString(),
      lastAccessAt: new Date(now).toISOString(),
      ...(opts.source ? { source: opts.source } : {})
    }
    this.entries.set(id, entry)
    if (owned) this.enforceCapacity()
    this.persist()
    return this.toResult(entry)
  }

  getEntry(id: string): TempFileEntry | null {
    this.ensureLoaded()
    const entry = this.entries.get(id)
    if (!entry) return null
    if (Date.now() > Date.parse(entry.expiresAt)) {
      this.deleteEntryFile(entry)
      this.entries.delete(id)
      this.persist()
      return null
    }
    if (!fs.existsSync(entry.filePath)) {
      this.entries.delete(id)
      this.persist()
      return null
    }
    return entry
  }

  touch(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    const now = Date.now()
    entry.lastAccessAt = new Date(now).toISOString()
    this.dirty = true
    if (now - this.lastPersistAt >= 60_000) {
      this.persist()
    }
  }

  delete(id: string): boolean {
    this.ensureLoaded()
    const entry = this.entries.get(id)
    if (!entry) return false
    this.deleteEntryFile(entry)
    this.entries.delete(id)
    this.persist()
    return true
  }

  cleanup(nowMs = Date.now()): TempFileCleanupReport {
    this.ensureLoaded()
    this.ensureDirs()
    let removedExpired = 0
    let removedOrphans = 0
    let freedBytes = 0
    const knownPaths = new Set<string>()

    for (const [id, entry] of this.entries.entries()) {
      const expired = nowMs > Date.parse(entry.expiresAt)
      const exists = fs.existsSync(entry.filePath)
      if (expired || !exists) {
        if (exists && this.deleteEntryFile(entry)) {
          freedBytes += entry.size
        }
        if (expired) removedExpired += 1
        this.entries.delete(id)
        continue
      }
      if (entry.owned) knownPaths.add(path.resolve(entry.filePath))
    }

    // Remove orphaned files inside uploads/ and artifacts/ not referenced by manifest.
    for (const bucket of ['uploads', 'artifacts'] as TempFileBucket[]) {
      const dir = this.bucketDir(bucket)
      let files: string[]
      try {
        files = fs.readdirSync(dir)
      } catch {
        continue
      }
      for (const name of files) {
        const full = path.resolve(dir, name)
        if (knownPaths.has(full)) continue
        try {
          const stat = fs.statSync(full)
          if (stat.isFile()) {
            fs.unlinkSync(full)
            removedOrphans += 1
            freedBytes += stat.size
          }
        } catch {
          // ignore
        }
      }
    }

    const evicted = this.enforceCapacity()
    freedBytes += evicted.freedBytes

    this.lastCleanupAt = new Date(nowMs).toISOString()
    this.persist()

    const current = this.stats()
    return {
      removedExpired,
      removedEvicted: evicted.removedEvicted,
      removedOrphans,
      freedBytes,
      remainingCount: current.totalCount,
      remainingBytes: current.totalBytes,
      cleanedAt: this.lastCleanupAt
    }
  }

  stats(): TempStorageStats {
    this.ensureLoaded()
    const cfg = this.config
    let uploadCount = 0
    let uploadBytes = 0
    let artifactCount = 0
    let artifactBytes = 0

    for (const entry of this.entries.values()) {
      if (entry.bucket === 'uploads') {
        uploadCount += 1
        uploadBytes += entry.size
      } else {
        artifactCount += 1
        artifactBytes += entry.size
      }
    }

    return {
      enabled: cfg.enabled !== false,
      dir: this.rootDir,
      uploads: { count: uploadCount, bytes: uploadBytes },
      artifacts: { count: artifactCount, bytes: artifactBytes },
      totalCount: uploadCount + artifactCount,
      totalBytes: uploadBytes + artifactBytes,
      maxUploadBytes: cfg.maxUploadBytes,
      maxTotalBytes: cfg.maxTotalBytes,
      uploadTtlMs: cfg.uploadTtlMs,
      artifactTtlMs: cfg.artifactTtlMs,
      cleanupIntervalMs: cfg.cleanupIntervalMs,
      ...(this.lastCleanupAt ? { lastCleanupAt: this.lastCleanupAt } : {})
    }
  }
}
