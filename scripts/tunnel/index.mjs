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
 *   pnpm run tunnel                                 # 交互选择入口方式
 *   pnpm run tunnel -- --quick                      # 直接要临时域名（不提问）
 *   pnpm run tunnel -- --hostname mcp.example.com   # 直接用命名隧道（缺授权自动弹浏览器）
 *   pnpm run tunnel -- --relay-only                 # 只启动本地中继
 *   pnpm run tunnel -- --install                    # 强制重新下载 cloudflared 后继续申请
 *   pnpm run tunnel -- --install-only               # 只下载/刷新 cloudflared 二进制
 *
 * 短命令见根 package.json：tunnel / tunnel:install / tunnel:relay
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ensureRelay, readDaemonConfig, reportRelayConnection, runSync, syncDaemon } from './daemon.mjs'
import { resolveTarget } from './prompt.mjs'

const root = path.resolve(import.meta.dirname, '../..')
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
        usageError('--hostname 需要一个域名，例如：pnpm run tunnel -- --hostname mcp.example.com')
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
          '用法: pnpm run tunnel -- [选项]',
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
      shell: process.platform === 'win32',
      fail
    })
    if (!fs.existsSync(dist)) fail(`构建后仍未找到 ${dist}`)
  }
  return import(pathToFileURL(dist).href)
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
  await loadEngine()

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
  log('二进制已就绪；需要开隧道时再执行 pnpm run tunnel。')
  process.exit(0)
}

const engine = await loadEngine()

/**
 * 选路发生在起中继之前：命名隧道可能要在浏览器里授权，
 * 不该让一个本地中继进程陪着用户等待。
 */
if (!options.relayOnly) {
  await resolveTarget(engine, options, { log, usageError, fail })
}

relayChild = await ensureRelay({
  root,
  port: options.port,
  isShuttingDown: () => shuttingDown,
  log,
  fail,
  cleanup
})

if (options.relayOnly) {
  const config = readDaemonConfig(configFile)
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

const sync = await syncDaemon({ home, configFile, session, connect: options.connect })
const relay = sync.target === 'daemon' ? await reportRelayConnection(sync.api, options.connect) : null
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
  lines.push('           启动 `pnpm run dev` 后执行端会读取该入口并自动校验')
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
