#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { CenterRuntime, builtinDescriptors, centerHome, loadConfig, normalizeConfig } from '@iss-ai/mcp-center-core'
import { filesMcp } from '@iss-ai/mcp-center-mcp-files'
import { gitMcp } from '@iss-ai/mcp-center-mcp-git'
import { shellMcp } from '@iss-ai/mcp-center-mcp-shell'
import { policyGuardPlugin } from '@iss-ai/mcp-center-plugin-policy-guard'
import { PluginHost } from '@iss-ai/mcp-center-plugin-sdk'
import { startControlServer } from './console/server.js'
import { IngressManager } from './ingress/index.js'
import { LocalRelaySupervisor } from './ingress/local-relay.js'
import { notifyToolListChanged } from './mcp/gateway-server.js'
import { RelayClient } from './transports/relay-client.js'
import { connectStdio } from './transports/stdio.js'

interface CliOptions {
  control: boolean
  stdio: boolean
  relay: boolean | null
  workspace?: string
  uiPort?: number
  relayUrl?: string
  channel?: string
  /** 这个进程的 stdio 承载哪个出口；不传就用声明了 stdio 的出口。 */
  endpoint?: string
}

const HELP = [
  'mcp-center — MCP 注册发现中心：注册各种 MCP，统一对外暴露，插件做权限拦截',
  '',
  '用法: mcp-center [选项]',
  '  --workspace <path>    内置执行器的工作区（默认当前目录）',
  '  --ui-port <port>      本地控制台端口（默认 8899）',
  '  --relay-url <url>     中继服务地址（默认 http://127.0.0.1:8787）',
  '  --channel <token>     中继房间密钥（默认自动生成并保存在配置文件）',
  '  --endpoint <id>       stdio 承载哪个出口（默认取声明了 stdio 的出口）',
  '  --relay               启动时自动连接中继',
  '  --no-relay            不连接中继',
  '  --no-control          不启动本地控制台',
  '  --no-stdio            不监听 stdio（只跑控制台与中继）',
  '  -h, --help            显示帮助',
  ''
].join('\n')

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { control: true, stdio: true, relay: null }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--no-control') options.control = false
    else if (arg === '--no-stdio') options.stdio = false
    else if (arg === '--no-relay') options.relay = false
    else if (arg === '--relay') options.relay = true
    else if (arg === '--workspace') options.workspace = argv[++i]
    else if (arg === '--ui-port') options.uiPort = Number(argv[++i])
    else if (arg === '--relay-url') options.relayUrl = argv[++i]
    else if (arg === '--channel') options.channel = argv[++i]
    else if (arg === '--endpoint') options.endpoint = argv[++i]
    else if (arg === '--help' || arg === '-h') {
      process.stderr.write(`${HELP}\n`)
      process.exit(0)
    }
  }
  return options
}

/**
 * 装配点：只有这里知道具体有哪些插件与工具集。
 *
 * core 只认 PluginHost 与 McpPackage 两个契约，所以加一个 mcp 包或插件
 * 只需要在这里各加一行，引擎、控制台与配置迁移都不用动。
 */
const plugins = new PluginHost([policyGuardPlugin])
const mcps = [filesMcp, shellMcp, gitMcp]
/** 配置层也要知道内置源：默认注册项与 v3 的 local 迁移都按它展开。 */
const configContext = { host: plugins, builtins: builtinDescriptors(mcps) }

const options = parseArgs(process.argv.slice(2))
const base = loadConfig(configContext)
const config = normalizeConfig(
  {
    ...base,
    workspace: options.workspace ?? process.env.MCP_CENTER_WORKSPACE ?? base.workspace,
    uiPort: options.uiPort ?? process.env.MCP_CENTER_UI_PORT ?? base.uiPort,
    relayUrl: options.relayUrl ?? process.env.MCP_CENTER_RELAY_URL ?? base.relayUrl,
    channel: options.channel ?? process.env.MCP_CENTER_CHANNEL ?? base.channel,
    autoConnect: options.relay ?? base.autoConnect
  },
  base,
  configContext
)

const runtime = new CenterRuntime(config, { pluginHost: plugins, mcps })
const localRelay = new LocalRelaySupervisor(runtime)
const relay = new RelayClient(runtime, { getDaemonSecret: () => localRelay.daemonSecret })
const ingress = new IngressManager(runtime, localRelay)

await runtime.start()
process.stderr.write(
  `[mcp-center] 已注册 ${config.servers.length} 个 MCP、${runtime.config.endpoints.length} 个分组，` +
    `出口 ${runtime.allEndpoints().length} 个，全量 ${runtime.toolNames().length} 个工具\n`
)

/**
 * 选出这个进程的 stdio 出口。
 *
 * 显式指定时尊重用户的选择（即便该出口没声明 stdio），否则优先取声明了 stdio 的
 * 那个出口，最后才退回第一个启用的——保证「什么都不传」也有一个确定的行为。
 */
function pickStdioEndpoint(): string | undefined {
  if (options.endpoint) {
    if (!runtime.viewOf(options.endpoint)) {
      const known = runtime
        .allEndpoints()
        .map((item) => item.id)
        .join('、')
      throw new Error(`未找到出口：${options.endpoint}（可用：${known}）`)
    }
    return options.endpoint
  }
  const declared = runtime.allEndpoints().find((item) => item.enabled && item.transports.includes('stdio'))
  return declared?.id
}

let stdioServer: Awaited<ReturnType<typeof connectStdio>> | undefined
if (options.stdio) {
  const endpointId = pickStdioEndpoint()
  stdioServer = await connectStdio(runtime, endpointId)
  runtime.onEvent((event) => {
    if (event.type !== 'catalog' || !stdioServer) return
    void notifyToolListChanged(stdioServer)
  })
  process.stderr.write(`[mcp-center] MCP stdio 已就绪（出口 ${endpointId ?? '全量'}，工作区 ${config.workspace}）\n`)
}

let control: Awaited<ReturnType<typeof startControlServer>> | undefined
let runtimeInfoFile: string | undefined
if (options.control) {
  try {
    control = await startControlServer(runtime, relay, { ingress, localRelay })
    process.stderr.write(`[mcp-center] 控制台 ${control.url}\n`)
    runtime.logger.log({
      level: 'info',
      tool: 'system',
      operation: 'read',
      message: `控制台已启动：${control.url}`
    })

    // Published so helper scripts can find the live control API even when the
    // port came from --ui-port or MCP_CENTER_UI_PORT instead of the config file.
    runtimeInfoFile = path.join(centerHome(), 'runtime.json')
    fs.mkdirSync(path.dirname(runtimeInfoFile), { recursive: true, mode: 0o700 })
    fs.writeFileSync(
      runtimeInfoFile,
      `${JSON.stringify(
        {
          pid: process.pid,
          uiPort: control.port,
          apiUrl: control.url,
          channel: runtime.config.channel,
          workspace: runtime.config.workspace,
          servers: runtime.config.servers.map((entry) => entry.id),
          endpoints: runtime.allEndpoints().map((item) => item.id),
          tools: runtime.toolNames(),
          startedAt: runtime.startedAt
        },
        null,
        2
      )}\n`,
      { mode: 0o600 }
    )
  } catch (error) {
    process.stderr.write(`[mcp-center] 控制台启动失败：${error instanceof Error ? error.message : String(error)}\n`)
    if (!options.stdio) {
      relay.disconnect()
      ingress.dispose()
      localRelay.dispose()
      runtime.shutdown()
      process.exit(1)
    }
  }
}

if (config.autoConnect) {
  if (options.control && localRelay.get().local && !process.env.MCP_CENTER_NO_AUTO_RELAY) {
    const started = await localRelay.start()
    if (!started.running && started.lastError) {
      process.stderr.write(`[mcp-center] ${started.lastError}\n`)
    }
  }
  relay.connect()
  if (options.control && localRelay.get().local && !process.env.MCP_CENTER_NO_AUTO_TUNNEL) {
    void ingress.autoStart()
  }
}

// 无控制台模式的 CLI stdio 进程（通常供 IDE 拉起）监听配置文件变更，
// 让桌面端或 Web 控制台保存的新规则与 MCP 列表自动热同步进来，避免双进程状态割裂。
let configWatcher: fs.FSWatcher | undefined
let reloadTimer: NodeJS.Timeout | undefined
if (!options.control) {
  const cfgFile = path.resolve(process.env.MCP_CENTER_CONFIG?.trim() || path.join(centerHome(), 'config.json'))
  const cfgDir = path.dirname(cfgFile)
  const cfgBase = path.basename(cfgFile)
  try {
    configWatcher = fs.watch(cfgDir, (_event, filename) => {
      if (filename && filename !== cfgBase) return
      if (reloadTimer) clearTimeout(reloadTimer)
      reloadTimer = setTimeout(() => {
        try {
          const reloaded = loadConfig(configContext)
          const merged = normalizeConfig(
            {
              ...reloaded,
              workspace: options.workspace ?? process.env.MCP_CENTER_WORKSPACE ?? reloaded.workspace,
              uiPort: options.uiPort ?? process.env.MCP_CENTER_UI_PORT ?? reloaded.uiPort,
              relayUrl: options.relayUrl ?? process.env.MCP_CENTER_RELAY_URL ?? reloaded.relayUrl,
              channel: options.channel ?? process.env.MCP_CENTER_CHANNEL ?? reloaded.channel,
              autoConnect: options.relay ?? reloaded.autoConnect
            },
            reloaded,
            configContext
          )
          runtime.applyExternalConfig(merged)
        } catch {
          // 忽略写入过程中的瞬时读错误
        }
      }, 250)
    })
    configWatcher.on('error', () => {
      configWatcher?.close()
      configWatcher = undefined
    })
    configWatcher.unref?.()
  } catch {
    // 部分受限环境不支持 fs.watch，安全跳过
  }
}

let shuttingDown = false
const shutdown = async () => {
  if (shuttingDown) return
  shuttingDown = true
  process.stderr.write('[mcp-center] 正在关闭…\n')
  if (reloadTimer) clearTimeout(reloadTimer)
  configWatcher?.close()
  relay.disconnect()
  ingress.dispose()
  localRelay.dispose()
  runtime.shutdown()
  if (runtimeInfoFile) {
    try {
      const raw = fs.readFileSync(runtimeInfoFile, 'utf8')
      const parsed = JSON.parse(raw) as { pid?: unknown }
      if (parsed?.pid === process.pid) {
        fs.rmSync(runtimeInfoFile, { force: true })
      }
    } catch {
      // runtime.json 已被删除或无法读取，忽略即可
    }
  }
  await control?.close().catch(() => undefined)
  await stdioServer?.close().catch(() => undefined)
  process.exit(0)
}

process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
const parentPort = (
  process as unknown as {
    parentPort?: { on: (event: string, listener: (event: { data?: { type?: string } }) => void) => void }
  }
).parentPort
parentPort?.on('message', (event) => {
  if (event?.data?.type === 'shutdown') void shutdown()
})
