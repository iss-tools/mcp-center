import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { centerHome, isInside } from '@iss-ai/mcp-center-shared/node'

/**
 * cloudflared is distributed as a standalone binary, so we never need a package
 * manager: download the right asset for this platform into <MCP_CENTER_HOME>/bin.
 */
const RELEASE_BASE = 'https://github.com/cloudflare/cloudflared/releases/latest/download'
const MIN_BYTES = 1_000_000
const DOWNLOAD_TIMEOUT_MS = 180_000

type ArchiveKind = 'tgz' | 'raw'

export interface CloudflaredBinary {
  path: string
  version: string
  /** True when the binary lives in ~/.mcp-center/bin (downloaded or placed by us). */
  managed: boolean
}

interface Asset {
  file: string
  archive: ArchiveKind
}

export interface InstallOptions {
  /** Human readable progress lines, forwarded to the console log stream. */
  onProgress?: (message: string) => void
  /** Redownload even when a managed binary already exists. */
  force?: boolean
}

export function cloudflaredBinDir(): string {
  return path.join(centerHome(), 'bin')
}

export function managedBinaryPath(): string {
  return path.join(cloudflaredBinDir(), process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')
}

/** Pick the standalone asset for a platform/arch pair. */
export function cloudflaredAsset(platform = process.platform, arch = process.arch): Asset {
  if (platform === 'darwin') {
    if (arch === 'arm64') return { file: 'cloudflared-darwin-arm64.tgz', archive: 'tgz' }
    if (arch === 'x64') return { file: 'cloudflared-darwin-amd64.tgz', archive: 'tgz' }
  } else if (platform === 'linux') {
    if (arch === 'x64') return { file: 'cloudflared-linux-amd64', archive: 'raw' }
    if (arch === 'arm64') return { file: 'cloudflared-linux-arm64', archive: 'raw' }
    if (arch === 'arm') return { file: 'cloudflared-linux-arm', archive: 'raw' }
    if (arch === 'ia32') return { file: 'cloudflared-linux-386', archive: 'raw' }
  } else if (platform === 'win32') {
    if (arch === 'x64') return { file: 'cloudflared-windows-amd64.exe', archive: 'raw' }
    if (arch === 'ia32') return { file: 'cloudflared-windows-386.exe', archive: 'raw' }
  }
  throw new Error(`暂不支持的平台：${platform}/${arch}，请用 CLOUDFLARED_BIN 指定现成的二进制`)
}

export function downloadBase(): string {
  return (process.env.CLOUDFLARED_DOWNLOAD_BASE ?? RELEASE_BASE).replace(/\/+$/, '')
}

interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  error?: Error
}

function execFileAsync(file: string, args: string[], timeoutMs?: number): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
          return
        }
        const errWithCode = error as NodeJS.ErrnoException & { code?: number | string }
        const code = typeof errWithCode.code === 'number' ? errWithCode.code : null
        resolve({
          code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          error
        })
      }
    )
  })
}

/** Read the version string, or an empty string when the binary cannot run. */
export async function cloudflaredVersion(binaryPath: string): Promise<string> {
  try {
    const result = await execFileAsync(binaryPath, ['--version'], 8_000)
    if (result.code !== 0) return ''
    const text = `${result.stdout}${result.stderr}`
    const match = text.match(/cloudflared version\s+(\S+)/i) ?? text.match(/(\d{4}\.\d+\.\d+)/)
    return match ? match[1] : (text.trim().split('\n')[0] ?? '')
  } catch {
    return ''
  }
}

/**
 * Locate a runnable cloudflared without requiring an installer or PATH entry.
 * Order: explicit override, our managed copy, PATH, then common install roots.
 */
export function findCloudflared(): string | null {
  const override = process.env.CLOUDFLARED_BIN
  if (override && fs.existsSync(override)) return override

  const managed = managedBinaryPath()
  if (fs.existsSync(managed)) return managed

  const pathEntries = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  const names = process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared']
  for (const entry of pathEntries) {
    for (const name of names) {
      const candidate = path.join(entry, name)
      if (fs.existsSync(candidate)) return candidate
    }
  }

  for (const candidate of ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared']) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

function proxyConfigured(): boolean {
  return Boolean(
    process.env.HTTPS_PROXY ??
    process.env.https_proxy ??
    process.env.HTTP_PROXY ??
    process.env.http_proxy ??
    process.env.ALL_PROXY ??
    process.env.all_proxy
  )
}

/** curl honours HTTPS_PROXY/HTTP_PROXY on every platform Node supports. */
async function downloadWithCurl(url: string, dest: string): Promise<void> {
  const result = await execFileAsync(
    process.platform === 'win32' ? 'curl.exe' : 'curl',
    ['-fsSL', '--retry', '2', '--max-time', '180', '-o', dest, url],
    DOWNLOAD_TIMEOUT_MS + 30_000
  )
  if (result.error || result.code !== 0) {
    const detail = result.stderr.trim() || result.error?.message || `退出码 ${result.code}`
    throw new Error(`下载 cloudflared 失败：${detail}`)
  }
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function verifyDownloadedFile(dest: string): Promise<void> {
  const stat = await fs.promises.stat(dest).catch(() => null)
  const size = stat?.size ?? 0
  if (size < MIN_BYTES) {
    throw new Error(`下载到的文件不完整（${size} 字节），请检查网络或代理`)
  }

  const expectedSha = process.env.CLOUDFLARED_SHA256?.trim().toLowerCase()
  if (expectedSha) {
    if (!/^[a-f0-9]{64}$/.test(expectedSha)) {
      throw new Error('CLOUDFLARED_SHA256 格式不合法（需要 64 位十六进制 SHA-256 摘要）')
    }
    const actualSha = await computeFileSha256(dest)
    const expectedBuf = Buffer.from(expectedSha, 'hex')
    const actualBuf = Buffer.from(actualSha, 'hex')
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      await fs.promises.rm(dest, { force: true }).catch(() => undefined)
      throw new Error(`cloudflared 校验失败（SHA-256 不匹配：期望 ${expectedSha}，实际 ${actualSha}）`)
    }
  }
}

async function downloadTo(url: string, dest: string, onProgress?: (message: string) => void): Promise<void> {
  // Node's fetch ignores HTTP(S)_PROXY, so prefer curl when a proxy is set.
  if (proxyConfigured()) {
    onProgress?.('检测到代理，使用 curl 下载…')
    await downloadWithCurl(url, dest)
  } else {
    onProgress?.(`正在下载 ${url}`)
    try {
      const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length < MIN_BYTES) throw new Error(`文件不完整（${buffer.length} 字节）`)
      await fs.promises.writeFile(dest, buffer)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      onProgress?.(`内置下载失败（${reason}），改用 curl 重试`)
      await downloadWithCurl(url, dest)
    }
  }

  await verifyDownloadedFile(dest)
}

/** 递归在解压目录内寻找 cloudflared 可执行文件，并校验真实路径严格落在 rootDir 内。 */
export async function findExtractedBinary(rootDir: string, targetName = 'cloudflared'): Promise<string | null> {
  const realRoot = await fs.promises.realpath(rootDir)
  const queue: string[] = [realRoot]

  while (queue.length > 0) {
    const dir = queue.shift()!
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const candidate = path.join(dir, entry.name)
      let realCandidate: string
      try {
        realCandidate = await fs.promises.realpath(candidate)
      } catch {
        continue
      }
      if (!isInside(realRoot, realCandidate)) continue

      let stat: fs.Stats
      try {
        stat = await fs.promises.stat(realCandidate)
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        if (!entry.isSymbolicLink()) queue.push(realCandidate)
        continue
      }
      if (stat.isFile() && path.basename(realCandidate) === targetName) {
        return realCandidate
      }
    }
  }

  return null
}

function installToTarget(source: string): void {
  fs.mkdirSync(cloudflaredBinDir(), { recursive: true, mode: 0o700 })
  const target = managedBinaryPath()
  try {
    fs.copyFileSync(source, target)
  } catch (error) {
    throw new Error(`写入 ${target} 失败：${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
  if (process.platform !== 'win32') fs.chmodSync(target, 0o755)
}

/** Download and unpack cloudflared into ~/.mcp-center/bin. */
export async function installCloudflared(options: InstallOptions = {}): Promise<CloudflaredBinary> {
  const target = managedBinaryPath()
  if (!options.force && fs.existsSync(target)) {
    const version = await cloudflaredVersion(target)
    if (version) return { path: target, version, managed: true }
  }

  const asset = cloudflaredAsset()
  const url = `${downloadBase()}/${asset.file}`
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mcp-center-cloudflared-'))
  try {
    const tmpFile = path.join(tmpDir, asset.file)
    await downloadTo(url, tmpFile, options.onProgress)

    let binary = tmpFile
    if (asset.archive === 'tgz') {
      options.onProgress?.('正在解压 cloudflared…')
      const result = await execFileAsync('tar', ['-xzf', tmpFile, '-C', tmpDir], 60_000)
      if (result.error || result.code !== 0) {
        throw new Error(`解压失败：${result.stderr.trim() || result.error?.message || '系统缺少 tar'}`)
      }
      const extracted = await findExtractedBinary(tmpDir, 'cloudflared')
      if (!extracted) throw new Error('压缩包里没有找到 cloudflared 可执行文件')
      binary = extracted
    }

    if (process.platform !== 'win32') fs.chmodSync(binary, 0o755)
    const version = await cloudflaredVersion(binary)
    if (!version) throw new Error('下载到的 cloudflared 无法执行（可能与当前架构不匹配）')

    installToTarget(binary)
    const installed = managedBinaryPath()
    const finalVersion = await cloudflaredVersion(installed)
    if (!finalVersion) {
      fs.rmSync(installed, { force: true })
      throw new Error('安装后无法执行 cloudflared，请改用 CLOUDFLARED_BIN 指定二进制')
    }
    options.onProgress?.(`cloudflared ${finalVersion} 已就绪（${installed}）`)
    return { path: installed, version: finalVersion, managed: true }
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Return any usable binary, downloading one on first use. */
export async function ensureCloudflared(options: InstallOptions = {}): Promise<CloudflaredBinary> {
  const existing = findCloudflared()
  if (existing) {
    const version = await cloudflaredVersion(existing)
    if (version) return { path: existing, version, managed: existing === managedBinaryPath() }
  }
  return installCloudflared(options)
}
