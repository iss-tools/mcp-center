import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function runSync(command, args, { fail, ...extra }) {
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

function guardSpawn(child, label, { log, cleanup }) {
  child.on('error', (error) => {
    log(`${label} 启动失败：${error.message}`)
    cleanup(1)
  })
  return child
}

export async function ensureRelay({ root, port, isShuttingDown, log, fail, cleanup }) {
  const local = `http://127.0.0.1:${port}`

  if (await probe(`${local}/health`)) {
    log(`本地中继已在运行 ${local}`)
    return null
  }

  const entry = path.join(root, 'apps/worker/dist/index.js')
  if (!fs.existsSync(entry)) {
    log('未找到中继构建产物，先执行构建…')
    // pnpm is a .cmd shim on Windows and cannot be spawned without a shell there.
    const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
    runSync(pnpmBin, ['--filter', '@iss-ai/mcp-center-worker...', 'build'], {
      cwd: root,
      stdio: 'inherit',
      shell: process.platform === 'win32',
      fail
    })
  }

  const relayChild = guardSpawn(
    spawn(process.execPath, [entry, '--port', String(port)], {
      stdio: ['ignore', 'pipe', 'pipe']
    }),
    '本地中继',
    { log, cleanup }
  )
  relayChild.stdout.on('data', (chunk) => process.stdout.write(chunk))
  relayChild.stderr.on('data', (chunk) => process.stderr.write(chunk))
  relayChild.on('exit', (code) => {
    if (!isShuttingDown()) {
      log(`本地中继进程已退出（code ${code ?? 0}）`)
      cleanup(code ?? 1)
    }
  })

  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await probe(`${local}/health`, 500)) return relayChild
    await sleep(200)
  }

  fail(`本地中继启动超时，请检查端口 ${port} 是否被占用。`)
  return relayChild
}

export function readDaemonConfig(configFile) {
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

function writeDaemonConfig(home, configFile, config) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const tmp = `${configFile}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmp, configFile)
}

function readRuntimeInfo(home) {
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
async function findDaemon(home, configFile, config) {
  const info = readRuntimeInfo(home)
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
export async function syncDaemon({ home, configFile, session, connect }) {
  const config = readDaemonConfig(configFile)
  const runtimeInfo = readRuntimeInfo(home)
  const headers = { 'content-type': 'application/json', 'x-mcp-center': '1' }
  const found = await findDaemon(home, configFile, config)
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
    if (connect) {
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
  writeDaemonConfig(home, configFile, next)
  return {
    target: 'file',
    api: `http://127.0.0.1:${Number(config?.uiPort ?? 8899)}`,
    channel: next.channel,
    uiPort: Number(config?.uiPort ?? 8899),
    stalePid: runtimeInfo?.pid,
    relayUrl: next.relayUrl ?? 'http://127.0.0.1:8787'
  }
}

export async function reportRelayConnection(api, connect) {
  if (!connect) return null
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
