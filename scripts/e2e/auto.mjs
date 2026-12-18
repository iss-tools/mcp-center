/**
 * 端到端测试的自动化外壳：拉起「中继 + 中心」，跑完 scripts/e2e/run.mjs 再收摊。
 *
 * 用独立的配置目录与非默认端口，不碰本机已经跑着的中心，也不写用户主目录。
 * 依赖 dist 产物（先 pnpm run build，或在 CI 里跟在 build 之后跑）。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const RELAY_PORT = Number(process.env.E2E_RELAY_PORT ?? 18_787)
const UI_PORT = Number(process.env.E2E_UI_PORT ?? 18_899)
const CHANNEL = process.env.E2E_CHANNEL ?? 'testchannel123'
const RELAY_URL = `http://127.0.0.1:${RELAY_PORT}`
const MCP_URL = `${RELAY_URL}/mcp?channel=${CHANNEL}`
const API = `http://127.0.0.1:${UI_PORT}`
const TIMEOUT_MS = 90_000

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-center-e2e-'))
const workspace = path.join(home, 'workspace')
fs.mkdirSync(workspace, { recursive: true })

// 先写一份隔离配置，确保测试使用独立端口、通道与工作区。
fs.writeFileSync(
  path.join(home, 'config.json'),
  `${JSON.stringify(
    {
      version: 4,
      workspace,
      uiPort: UI_PORT,
      relayUrl: RELAY_URL,
      channel: CHANNEL,
      autoConnect: true,
      approvalTimeoutMs: 20_000,
      shellTimeoutMs: 20_000,
      maxOutputChars: 30_000
    },
    null,
    2
  )}\n`,
  { mode: 0o600 }
)

const children = []
const output = []

function launch(name, command, args, env) {
  const child = spawn(command, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const record = (chunk) => {
    for (const line of chunk.toString().split(/\r?\n/)) {
      if (line.trim()) output.push(`[${name}] ${line}`)
    }
  }
  child.stdout.on('data', record)
  child.stderr.on('data', record)
  child.on('exit', (code, signal) => {
    if (!shuttingDown && code !== 0) {
      fail(`${name} 提前退出（code=${code} signal=${signal}）`)
    }
  })
  children.push({ name, child })
  return child
}

let shuttingDown = false
let exitCode = 0

function stopAll(signal = 'SIGTERM') {
  shuttingDown = true
  for (const { child } of children) {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill(signal)
      } catch {
        // 已经退出的进程忽略即可
      }
    }
  }
}

async function stopAllAndWait(timeoutMs = 5_000) {
  stopAll('SIGTERM')
  const pending = children
    .filter(({ child }) => child.exitCode === null)
    .map(
      ({ child }) =>
        new Promise((resolve) => {
          if (child.exitCode !== null) return resolve()
          child.once('exit', resolve)
        })
    )
  if (pending.length === 0) return

  await Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, timeoutMs))])

  const stillAlive = children.filter(({ child }) => child.exitCode === null)
  if (stillAlive.length > 0) {
    stopAll('SIGKILL')
    await Promise.race([
      Promise.all(
        stillAlive.map(
          ({ child }) =>
            new Promise((resolve) => {
              if (child.exitCode !== null) return resolve()
              child.once('exit', resolve)
            })
        )
      ),
      new Promise((resolve) => setTimeout(resolve, 1_000))
    ])
  }
}

function removeHome() {
  try {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  } catch {
    // 临时目录位于 os.tmpdir()，偶发残留句柄时不让已通过的 E2E 误报失败
  }
}

function cleanupSync() {
  stopAll()
  removeHome()
}

async function cleanup() {
  await stopAllAndWait()
  removeHome()
}

function fail(message) {
  if (shuttingDown) return
  exitCode = 1
  console.error(`\n✗ ${message}`)
  console.error(output.slice(-40).join('\n'))
  cleanupSync()
  process.exit(1)
}

async function waitFor(label, probe, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      if (await probe()) return
    } catch {
      // 还没起来，继续等
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  fail(`等待超时：${label}`)
}

async function getJson(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} → ${response.status}`)
  return response.json()
}

process.on('SIGINT', () => {
  cleanupSync()
  process.exit(130)
})
process.on('SIGTERM', () => {
  cleanupSync()
  process.exit(130)
})
process.on('exit', () => {
  if (!shuttingDown) stopAll()
})

console.log(`临时目录 ${home}`)
launch('relay', process.execPath, [path.join(ROOT, 'apps/worker/dist/index.js'), '--port', String(RELAY_PORT)], {})
launch('center', process.execPath, [path.join(ROOT, 'apps/server/dist/cli.js'), '--no-stdio'], {
  MCP_CENTER_HOME: home,
  MCP_CENTER_WORKSPACE: workspace,
  MCP_CENTER_UI_PORT: String(UI_PORT),
  MCP_CENTER_RELAY_URL: RELAY_URL,
  MCP_CENTER_CHANNEL: CHANNEL,
  MCP_CENTER_NO_AUTO_TUNNEL: '1'
})

await waitFor('控制台与中继就绪', async () => {
  const state = await getJson(`${API}/api/state`)
  return state?.status?.relay?.state === 'connected'
})

console.log(`中心已连上中继 ${RELAY_URL}，开始执行 e2e 断言`)

const e2e = spawn(process.execPath, [path.join(ROOT, 'scripts/e2e/run.mjs')], {
  cwd: ROOT,
  env: { ...process.env, MCP_CENTER_UI_PORT: String(UI_PORT), MCP_CENTER_E2E_MCP: MCP_URL },
  stdio: 'inherit'
})
children.push({ name: 'e2e', child: e2e })

const guard = setTimeout(() => fail(`e2e 超时（${TIMEOUT_MS}ms）`), TIMEOUT_MS)

const code = await new Promise((resolve) => e2e.on('exit', resolve))
clearTimeout(guard)

if (code !== 0) {
  exitCode = 1
  console.error(`\n✗ e2e 失败（exit=${code}）`)
  console.error(output.slice(-40).join('\n'))
} else {
  console.log('✓ e2e 全部通过（中继 + 中心 + 控制台）')
}

await cleanup()
process.exit(exitCode)
