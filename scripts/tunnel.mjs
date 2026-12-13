#!/usr/bin/env node
/**
 * 一条命令把本机中继暴露到公网：
 *
 *   1. 问你要哪种入口：随机临时域名，还是固定域名的命名隧道
 *   2. 确认本地中继在跑（不在跑就用已构建产物拉起来）
 *   3. 交给与控制台完全相同的隧道引擎：缺 cloudflared 就下载，命名隧道缺授权就打开浏览器
 *   4. 把公网入口写进同一份配置；控制台启动时读它、校验它、失效则提示重新获取
 *
 * 本机地址与公网域名同时可用，控制台里也能完成同样的操作。
 *
 * 用法:
 *   npm run tunnel                                 # 交互选择入口方式
 *   npm run tunnel -- --quick                      # 直接要临时域名（不提问）
 *   npm run tunnel -- --hostname mcp.example.com   # 直接用命名隧道（缺授权自动弹浏览器）
 *   npm run tunnel -- --relay-only                 # 只启动本地中继
 *   npm run tunnel -- --install                    # 强制重新下载 cloudflared 后继续申请
 *   npm run tunnel -- --install-only               # 只下载/刷新 cloudflared 二进制
 *
 * 短命令见根 package.json：tunnel / tunnel:install / tunnel:relay
 */
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const home = process.env.MCP_CENTER_HOME?.trim() || path.join(os.homedir(), '.mcp-center')
const configFile = path.join(home, 'config.json')

const options = parseArgs(process.argv.slice(2))

let relayChild = null
let tunnelChild = null
let shuttingDown = false

function parseArgs(argv) {
  const parsed = {
    port: Number(process.env.MCP_CENTER_RELAY_PORT ?? 8787),
    hostname: undefined,
    quick: false,
    name: 'mcp-center',
    install: false,
    installOnly: false,
    connect: true,
    relayOnly: false
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--port' || arg === '-p') parsed.port = Number(argv[++i])
    else if (arg === '--hostname') {
      const value = argv[++i]
      // 忘了带域名时不要静默退化成临时域名。
      if (!value || value.startsWith('-')) {
        usageError('--hostname 需要一个域名，例如：npm run tunnel -- --hostname mcp.example.com')
      }
      parsed.hostname = value
    } else if (arg === '--quick' || arg === '--random') parsed.quick = true
    else if (arg === '--name') parsed.name = argv[++i]
    else if (arg === '--install') parsed.install = true
    else if (arg === '--install-only') parsed.installOnly = true
    else if (arg === '--no-connect') parsed.connect = false
    else if (arg === '--relay-only') parsed.relayOnly = true
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        [
          '用法: npm run tunnel -- [选项]',
          '',
          '  不带选项直接运行会问你要哪种入口：临时域名还是命名隧道。',
          '',
          '  --quick            直接申请临时 trycloudflare.com 域名，不提问',
          '  --hostname <域名>  直接用命名隧道（固定域名，缺授权会自动打开浏览器）',
          '  --name <隧道名>    命名隧道名称（默认 mcp-center）',
          '  --port <端口>      本地中继端口（默认 8787）',
          '  --install          强制重新下载 cloudflared（默认缺失时自动下载）',
          '  --install-only     只下载/刷新 cloudflared 二进制，不开隧道',
          '  --no-connect       只写配置，不自动连接执行端',
          '  --relay-only       只启动本地中继，不开隧道',
          ''
        ].join('\n')
      )
      process.exit(0)
    }
  }

  if (!Number.isInteger(parsed.port) || parsed.port <= 0 || parsed.port > 65_535) {
    usageError(`端口不合法：${parsed.port}`)
  }

  return parsed
}

function log(message) {
  process.stdout.write(`[tunnel] ${message}\n`)
}

/**
 * 参数阶段的错误：此时还没有子进程，直接退出即可。
 * 不能走 fail()，因为 cleanup() 依赖的模块状态尚未初始化。
 */
function usageError(message) {
  process.stderr.write(`[tunnel] ${message}\n`)
  process.exit(1)
}

function fail(message) {
  process.stderr.write(`[tunnel] ${message}\n`)
  cleanup(1)
}

const interactive = Boolean(process.stdin.isTTY)

/**
 * 整段提问共用一个 readline 实例：多次开关会让提前输入（typeahead）丢失，
 * Ctrl+C / Ctrl+D 也会以 AbortError 的形式把栈吐到终端上。
 */
let promptRl = null

function promptInterface() {
  if (promptRl) return promptRl
  promptRl = readline.createInterface({ input: process.stdin, output: process.stdout })
  promptRl.on('SIGINT', () => {
    closePrompt()
    process.stdout.write('\n')
    usageError('已取消，未做任何改动。')
  })
  return promptRl
}

function closePrompt() {
  if (!promptRl) return
  const rl = promptRl
  promptRl = null
  rl.close()
}

/** 返回 null 表示用户取消（Ctrl+D / EOF），调用方自行决定退出方式。 */
async function ask(question) {
  try {
    return (await promptInterface().question(question)).trim()
  } catch {
    return null
  }
}

/** hostname 只接受裸域名：协议、路径、端口都交给 ingress 之外的层去处理。 */
function validateHostname(value) {
  if (!value || value.startsWith('-')) return '请输入域名本身，例如 mcp.example.com'
  if (/^[a-z]+:\/\//i.test(value)) return '不要带协议前缀，只填域名，例如 mcp.example.com'
  if (/[/:?#\s]/.test(value)) return '只填主机名，不要带路径、端口或查询串'
  if (!value.includes('.')) return '看起来不像完整域名（缺少点号）'
  return null
}

async function askHostname() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const answer = await ask('\n固定域名（需已托管在 Cloudflare，例如 mcp.example.com）: ')
    if (answer === null) usageError('已取消，未做任何改动。')
    const problem = validateHostname(answer)
    if (!problem) return answer
    log(problem)
  }
  return usageError('多次输入都不像域名，已退出。可用 npm run tunnel -- --hostname <域名> 直接指定。')
}

/**
 * 让用户选入口方式，并在需要时先把授权准备好。
 * 选择结果写回 options.hostname（空 = 临时域名）。
 */
async function resolveTarget(engine) {
  if (options.hostname) {
    const problem = validateHostname(options.hostname)
    if (problem) usageError(problem)
  } else if (!options.quick) {
    if (!interactive) {
      usageError(
        '当前不是交互式终端，请显式指定：npm run tunnel -- --quick 或 npm run tunnel -- --hostname mcp.example.com'
      )
    }

    process.stdout.write(
      [
        '',
        '请选择公网入口方式：',
        '  1) 随机临时域名  *.trycloudflare.com，不用 Cloudflare 账号，进程退出即失效',
        '  2) 命名隧道      固定域名，重启后不变；需要一次 Cloudflare 浏览器授权',
        ''
      ].join('\n')
    )

    let choice = ''
    let chosen = false
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const answer = await ask('输入 1 或 2 [1]: ')
      if (answer === null) usageError('已取消，未做任何改动。')
      if (answer === '' || answer === '1' || answer === '2') {
        choice = answer || '1'
        chosen = true
        break
      }
      log('只能输入 1 或 2（回车等于 1）')
    }
    if (!chosen) usageError('没有选择入口方式，已退出。')

    if (choice === '2') {
      log('命名隧道需要 Cloudflare 授权：浏览器里选一次域名并确认即可，授权会缓存在 ~/.cloudflared/cert.pem')
      options.hostname = await askHostname()
    }
  }

  // 提问结束就交还终端，后面中继与 cloudflared 的输出不该被 readline 接管。
  closePrompt()

  if (!options.hostname) return

  log('检查 Cloudflare 授权…')
  try {
    await engine.ensureCloudflareAuth({
      allowInteractiveLogin: interactive,
      onLog: (message) => log(message)
    })
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function runSync(command, args, extra = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...extra })
  if (result.status !== 0 && !extra.allowFail) {
    const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-3).join('\n')
    fail(`${command} ${args.join(' ')} 失败${detail ? `\n${detail}` : ''}`)
  }
  return result
}

async function httpJson(url, init = {}, timeoutMs = 3000) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
  const text = await response.text()
  let data
  try {
    data = text ? JSON.parse(text) : undefined
  } catch {
    data = text
  }
  if (!response.ok) {
    const detail = data && typeof data === 'object' && data.error ? data.error : text
    throw new Error(`${response.status} ${detail}`)
  }
  return data
}

async function probe(url, timeoutMs = 1500) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    return response.ok
  } catch {
    return false
  }
}

/**
 * The tunnel engine lives in apps/server so the console and this script cannot
 * drift apart. Built output is imported directly; build it once if missing.
 */
async function loadEngine() {
  const dist = path.join(root, 'apps/server/dist/ingress/tunnel.js')
  if (!fs.existsSync(dist)) {
    log('未找到隧道引擎构建产物，先执行构建…')
    const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
    runSync(pnpmBin, ['--filter', '@iss-ai/mcp-center-server...', 'build'], {
      cwd: root,
      stdio: 'inherit',
      shell: process.platform === 'win32'
    })
    if (!fs.existsSync(dist)) fail(`构建后仍未找到 ${dist}`)
  }
  return import(pathToFileURL(dist).href)
}

async function ensureRelay() {
  const local = `http://127.0.0.1:${options.port}`

  if (await probe(`${local}/health`)) {
    log(`本地中继已在运行 ${local}`)
    return
  }

  const entry = path.join(root, 'apps/worker/dist/index.js')
  if (!fs.existsSync(entry)) {
    log('未找到中继构建产物，先执行构建…')
    // pnpm is a .cmd shim on Windows and cannot be spawned without a shell there.
    const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
    runSync(pnpmBin, ['--filter', '@iss-ai/mcp-center-worker...', 'build'], {
      cwd: root,
      stdio: 'inherit',
      shell: process.platform === 'win32'
    })
  }

  relayChild = guardSpawn(
    spawn(process.execPath, [entry, '--port', String(options.port)], {
      stdio: ['ignore', 'pipe', 'pipe']
    }),
    '本地中继'
  )
  relayChild.stdout.on('data', (chunk) => process.stdout.write(chunk))
  relayChild.stderr.on('data', (chunk) => process.stderr.write(chunk))
  relayChild.on('exit', (code) => {
    if (!shuttingDown) {
      log(`本地中继进程已退出（code ${code ?? 0}）`)
      cleanup(code ?? 1)
    }
  })

  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await probe(`${local}/health`, 500)) return
    await sleep(200)
  }

  fail(`本地中继启动超时，请检查端口 ${options.port} 是否被占用。`)
}

function guardSpawn(child, label) {
  child.on('error', (error) => {
    log(`${label} 启动失败：${error.message}`)
    cleanup(1)
  })
  return child
}

function readDaemonConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function generateChannel() {
  return crypto.randomBytes(18).toString('base64url')
}

function writeDaemonConfig(config) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const tmp = `${configFile}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, configFile)
}

function readRuntimeInfo() {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(home, 'runtime.json'), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * 找到正在运行的执行端。优先用 runtime.json 里发布的端口，
 * 因为 --ui-port / MCP_CENTER_UI_PORT 不一定会写进配置文件。
 *
 * 只接受配置文件路径与本脚本一致的实例，避免误改另一个 home 下的执行端。
 */
async function findDaemon(config) {
  const info = readRuntimeInfo()
  const expected = path.resolve(configFile)
  const candidates = [Number(info?.uiPort), Number(config?.uiPort)].filter(
    (port) => Number.isInteger(port) && port > 0 && port < 65_536
  )

  for (const port of [...new Set(candidates)]) {
    const api = `http://127.0.0.1:${port}`
    try {
      const state = await httpJson(`${api}/api/state`, {}, 1500)
      if (!state?.config) continue
      const actual = state.status?.configPath
      if (!actual || path.resolve(actual) !== expected) continue
      return { api, state }
    } catch {
      // try the next candidate
    }
  }

  return null
}

/**
 * Both fronts persist the same shape, so the console can read a tunnel created
 * by this script (and vice versa) and verify it on the next start.
 */
async function syncDaemon(session) {
  const config = readDaemonConfig()
  const runtimeInfo = readRuntimeInfo()
  const headers = { 'content-type': 'application/json', 'x-mcp-center': '1' }
  const found = await findDaemon(config)
  const ingress = {
    mode: session.kind === 'named' ? 'cloudflare-named' : 'cloudflare-quick',
    publicOrigin: session.origin,
    hostname: session.hostname,
    tunnelName: session.tunnelName,
    tunnelId: session.tunnelId,
    protocol: session.protocol,
    updatedAt: new Date().toISOString()
  }

  if (found) {
    const { api, state } = found
    await httpJson(`${api}/api/config`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ingress })
    })
    if (options.connect) {
      await httpJson(`${api}/api/relay/connect`, { method: 'POST', headers }).catch(() => undefined)
    }
    return {
      target: 'daemon',
      api,
      channel: state.config.channel,
      uiPort: Number(new URL(api).port),
      relayUrl: state.config.relayUrl
    }
  }

  const next = { ...(config ?? {}), ingress }
  if (!next.channel) next.channel = generateChannel()
  writeDaemonConfig(next)
  return {
    target: 'file',
    api: `http://127.0.0.1:${Number(config?.uiPort ?? 8899)}`,
    channel: next.channel,
    uiPort: Number(config?.uiPort ?? 8899),
    stalePid: runtimeInfo?.pid,
    relayUrl: next.relayUrl ?? 'http://127.0.0.1:8787'
  }
}

async function reportRelayConnection(api) {
  if (!options.connect) return null
  for (let attempt = 0; attempt < 15; attempt += 1) {
    await sleep(400)
    try {
      const state = await httpJson(`${api}/api/state`, {}, 1500)
      const relay = state?.status?.relay
      if (!relay) continue
      if (relay.state === 'connected') return relay
      if (attempt === 14) return relay
    } catch {
      return null
    }
  }
  return null
}

function cleanup(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  if (tunnelChild && tunnelChild.exitCode === null) {
    try {
      tunnelChild.kill('SIGTERM')
    } catch {
      // ignore
    }
  }
  if (relayChild && relayChild.exitCode === null) {
    try {
      relayChild.kill('SIGTERM')
    } catch {
      // ignore
    }
  }
  process.exit(code)
}

process.on('SIGINT', () => {
  log('正在关闭隧道与本地中继…')
  cleanup(0)
})
process.on('SIGTERM', () => cleanup(0))

// ---------------------------------------------------------------- main

/**
 * --install-only 是「准备动作」：不需要本地中继，也不该拉起 cloudflared，
 * 只碰二进制，所以放在 ensureRelay() 之前直接结束。
 */
if (options.installOnly) {
  await loadEngine() // 顺带保证 apps/server/dist 有产物（缺了会先构建）

  const cloudflaredModule = await import(pathToFileURL(path.join(root, 'apps/server/dist/ingress/cloudflared.js')).href)

  let binary
  try {
    binary = await cloudflaredModule.installCloudflared({
      force: true,
      onProgress: (message) => log(message)
    })
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }

  log(`cloudflared ${binary.version}  ${binary.path}${binary.managed ? '（自动下载）' : ''}`)
  log('二进制已就绪；需要开隧道时再执行 npm run tunnel。')
  process.exit(0)
}

const engine = await loadEngine()

/**
 * 选路发生在起中继之前：命名隧道可能要在浏览器里授权，
 * 不该让一个本地中继进程陪着用户等待。
 */
if (!options.relayOnly) {
  await resolveTarget(engine)
}

await ensureRelay()

if (options.relayOnly) {
  const config = readDaemonConfig()
  const channel = config?.channel ?? '<channel>'
  process.stdout.write(
    [
      '',
      `本地中继  http://127.0.0.1:${options.port}`,
      `MCP 地址  http://127.0.0.1:${options.port}/mcp?channel=${channel}`,
      '未开启隧道；Ctrl+C 结束。',
      ''
    ].join('\n')
  )
  setInterval(() => undefined, 1 << 30)
  await new Promise(() => undefined)
}

if (options.install) {
  log('强制重新下载 cloudflared…')
  const cloudflaredModule = await import(pathToFileURL(path.join(root, 'apps/server/dist/ingress/cloudflared.js')).href)
  try {
    await cloudflaredModule.installCloudflared({ force: true, onProgress: (message) => log(message) })
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
  }
}

let session
try {
  session = await engine.openTunnel({
    origin: `http://127.0.0.1:${options.port}`,
    hostname: options.hostname,
    name: options.name,
    home,
    // 命名隧道缺授权时直接拉起浏览器；没有 TTY 时交给引擎报错并给出命令。
    allowInteractiveLogin: Boolean(process.stdin.isTTY),
    onLog: (message, level) => log(level === 'warn' ? `提示：${message}` : message)
  })
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}

tunnelChild = session.child
tunnelChild.on('exit', (code) => {
  if (!shuttingDown) {
    log(`cloudflared 已退出（code ${code ?? 0}）`)
    cleanup(code ?? 1)
  }
})

const publicUrl = session.origin
log(`公网域名 ${publicUrl}，检查是否可达…`)

// Same probe as the console, including proxy support.
const reachable = session.reachable || (await engine.verifyPublicOrigin(publicUrl, 3))
if (!reachable) {
  log('公网健康检查暂未通过，仍继续写入配置（Cloudflare 边缘节点可能需要更久生效）。')
}

const sync = await syncDaemon(session)
const relay = sync.target === 'daemon' ? await reportRelayConnection(sync.api) : null
const mcpUrl = `${publicUrl}/mcp?channel=${encodeURIComponent(sync.channel)}`
const statusUrl = `${publicUrl}/status?channel=${encodeURIComponent(sync.channel)}`
const localMcpUrl = `${sync.relayUrl ?? `http://127.0.0.1:${options.port}`}/mcp?channel=${encodeURIComponent(sync.channel)}`

const lines = [
  '',
  '──────────────────────────────────────────────',
  `本地中继  http://127.0.0.1:${options.port}`,
  `公网入口  ${publicUrl}`,
  `公网 MCP  ${mcpUrl}`,
  `本机 MCP  ${localMcpUrl}`,
  `状态查询  ${statusUrl}`,
  '──────────────────────────────────────────────'
]

if (sync.target === 'daemon') {
  const state = relay?.state === 'connected' ? '已连接' : (relay?.state ?? '未连接')
  lines.push(`执行端    控制台 ${sync.api}（中继 ${state}），公网入口已登记`)
  if (relay?.state === 'error' && relay.lastError) lines.push(`            ${relay.lastError}`)
} else {
  lines.push(`执行端    未运行，公网入口已写入 ${configFile}`)
  lines.push('           启动 `npm run dev` 后执行端会读取该入口并自动校验')
}

const remoteRelay = /^https?:\/\/(?!127\.0\.0\.1|localhost|\[::1\])/i.test(sync.relayUrl ?? '')
if (remoteRelay) {
  lines.push(`注意      执行端连接的是远端中继 ${sync.relayUrl}，本隧道指向本机中继，`)
  lines.push('           如需公网调用请把中继地址改回 http://127.0.0.1:8787，或在控制台填写远端域名。')
}

if (session.kind === 'named') {
  lines.push(`隧道      命名隧道 ${session.tunnelName}，固定域名重启后不变`)
} else {
  lines.push('临时域名在 cloudflared 重启后会变化，重新运行本脚本即可自动更新。')
}

lines.push('本地与公网地址同时可用。Ctrl+C 结束。', '')
process.stdout.write(`${lines.join('\n')}\n`)

// Keep the supervisor alive even if neither child holds the event loop.
setInterval(() => undefined, 1 << 30)
