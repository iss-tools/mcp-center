import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_TEMP_STORAGE_CONFIG, type TempStorageConfig } from '@iss-ai/mcp-center-shared'
import { TempFileSizeError, TempFileStore } from '../src/temp-files.js'

const tempDirs: string[] = []

function makeStore(overrides: Partial<TempStorageConfig> = {}, publicOrigin = 'https://mcp.example.com') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-temp-store-'))
  tempDirs.push(dir)
  const cfg: TempStorageConfig = {
    ...DEFAULT_TEMP_STORAGE_CONFIG,
    dir,
    ...overrides
  }
  const store = new TempFileStore({
    config: () => cfg,
    publicOrigin: () => publicOrigin,
    secret: () => 'unit-test-secret-key'
  })
  return { store, dir, cfg }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('TempFileStore', () => {
  it('saves uploads and artifacts in separate buckets and returns signed download URLs', () => {
    const { store, dir } = makeStore()
    const upload = store.saveUpload({
      data: Buffer.from('hello upload'),
      filename: 'input.txt',
      mimeType: 'text/plain'
    })
    const artifact = store.saveArtifact({
      data: Buffer.from([1, 2, 3, 4]),
      filename: 'qr.png',
      mimeType: 'image/png'
    })

    expect(upload.bucket).toBe('uploads')
    expect(artifact.bucket).toBe('artifacts')
    expect(upload.downloadUrl.startsWith('https://mcp.example.com/files/')).toBe(true)
    expect(artifact.downloadUrl.startsWith('https://mcp.example.com/files/')).toBe(true)

    const stats = store.stats()
    expect(stats.uploads.count).toBe(1)
    expect(stats.artifacts.count).toBe(1)
    expect(stats.totalCount).toBe(2)
    expect(fs.existsSync(path.join(dir, 'uploads'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'artifacts'))).toBe(true)

    const parsed = new URL(artifact.downloadUrl)
    const verified = store.verifyToken(artifact.fileId, parsed.searchParams.get('exp'), parsed.searchParams.get('sig'))
    expect(verified.valid).toBe(true)

    const tampered = store.verifyToken(artifact.fileId, parsed.searchParams.get('exp'), 'tampered-sig')
    expect(tampered.valid).toBe(false)
    expect(tampered.reason).toBe('bad_signature')

    const expired = store.verifyToken(artifact.fileId, String(Date.now() - 10_000), parsed.searchParams.get('sig'))
    expect(expired.valid).toBe(false)
    expect(expired.reason).toBe('expired')
  })

  it('enforces maxUploadBytes limit', () => {
    const { store } = makeStore({ maxUploadBytes: 10 })
    expect(() =>
      store.saveUpload({
        data: Buffer.alloc(11, 'a'),
        filename: 'too-big.bin'
      })
    ).toThrow(TempFileSizeError)

    const ok = store.saveUpload({ data: Buffer.alloc(10, 'b'), filename: 'ok.bin' })
    expect(ok.size).toBe(10)
  })

  it('cleans up expired entries and orphaned files', () => {
    const { store, dir } = makeStore({ uploadTtlMs: 60_000 })
    const saved = store.saveUpload({
      data: Buffer.from('temp data'),
      filename: 'old.txt',
      ttlMs: 60_000
    })

    const orphanPath = path.join(dir, 'artifacts', 'orphan.bin')
    fs.writeFileSync(orphanPath, Buffer.from('orphan'))

    const report = store.cleanup(Date.now() + 120_000)
    expect(report.removedExpired).toBe(1)
    expect(report.removedOrphans).toBe(1)
    expect(store.getEntry(saved.fileId)).toBeNull()
    expect(fs.existsSync(orphanPath)).toBe(false)
    expect(store.stats().totalCount).toBe(0)
  })

  it('evicts oldest owned files when exceeding maxTotalBytes', () => {
    const { store } = makeStore({ maxTotalBytes: 15 })
    const first = store.saveArtifact({ data: Buffer.alloc(6, '1'), filename: '1.bin' })
    const second = store.saveArtifact({ data: Buffer.alloc(6, '2'), filename: '2.bin' })
    store.touch(second.fileId)
    const third = store.saveArtifact({ data: Buffer.alloc(6, '3'), filename: '3.bin' })

    expect(store.getEntry(first.fileId)).toBeNull()
    expect(store.getEntry(second.fileId)).not.toBeNull()
    expect(store.getEntry(third.fileId)).not.toBeNull()
    expect(store.stats().totalBytes).toBeLessThanOrEqual(15)
  })

  it('registers existing files without taking ownership or deleting them on cleanup', () => {
    const { store, dir } = makeStore()
    const externalFile = path.join(dir, 'external.png')
    fs.writeFileSync(externalFile, Buffer.from('pngbytes'))

    const registered = store.registerExistingFile(externalFile, { bucket: 'artifacts', ttlMs: 60_000 })
    expect(registered.originalName).toBe('external.png')

    const report = store.cleanup(Date.now() + 120_000)
    expect(report.removedExpired).toBe(1)
    expect(fs.existsSync(externalFile)).toBe(true)
  })
})
