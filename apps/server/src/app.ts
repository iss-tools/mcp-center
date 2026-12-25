import fs from 'node:fs'
import path from 'node:path'
import {
  CenterRuntime,
  builtinDescriptors,
  centerHome,
  createFileConfigStore,
  defaultConfig,
  loadConfig,
  mergeNewBuiltins,
  normalizeConfig,
  type AuditStore,
  type CommandStore,
  type ConfigStore,
  type McpPackage
} from '@iss-ai/mcp-center-core'
import { policyGuardPlugin } from '@iss-ai/mcp-center-plugin-policy-guard'
import { PluginHost, type CenterPlugin } from '@iss-ai/mcp-center-plugin-sdk'
import { builtinMcps } from './builtin-mcps.js'
import { startControlServer, type ControlServer } from './console/server.js'
import { IngressManager } from './ingress/index.js'
import { LocalRelaySupervisor } from './ingress/local-relay.js'
import { notifyToolListChanged } from './mcp/gateway-server.js'
import { McpOAuthServer } from './oauth/server.js'
import { RelayClient } from './transports/relay-client.js'
import { connectStdio } from './transports/stdio.js'

export interface McpCenterOptions {
  /** 是否启动本地控制台与 /api/v1 HTTP 服务（默认 true） */
  control?: boolean
  /** 是否监听 stdio MCP 传输（嵌入 Node.js 后端建议 false，CLI 默认 true） */
  stdio?: boolean
  /** 是否自动连接中继（null/undefined 表示跟随配置文件） */
  relay?: boolean | null
  workspace?: string
  uiPort?: number
  relayUrl?: string
  channel?: string
  /** stdio 承载哪个出口；不传就用声明了 stdio 的出口。 */
  endpoint?: string
  /** 自定义数据目录（等同于设置 MCP_CENTER_HOME）。 */
  homeDir?: string
  /** 自定义配置文件路径（无需改环境变量即可指定落盘文件）。 */
  configPath?: string
  /** 自定义配置持久化适配器（例如持久化到数据库 / Redis / 内存），优先级高于 configPath。 */
  configStore?: ConfigStore
  /** 自定义审计日志存储适配器（不传时默认写入本地按天 NDJSON 文件）。 */
  auditStore?: AuditStore
  /** 自定义命令执行历史存储适配器（不传时默认写入本地按天 JSON 文件）。 */
  commandStore?: CommandStore
  /** 自定义内置 MCP 工具集（默认内置 files / shell / git） */
  mcps?: McpPackage[]
  /** 自定义插件列表（默认内置 policyGuardPlugin） */
  plugins?: CenterPlugin[]
  /** 是否将运行状态写入 ~/.mcp-center/runtime.json（默认 true） */
  writeRuntimeInfo?: boolean
  /** 无控制台模式下是否监听配置文件热重载（默认 true，自定义 configStore 时自动关闭） */
  watchConfig?: boolean
  /** 静默 stderr 运行日志（默认 false） */
  silent?: boolean
}

export interface McpCenterInstance {
  runtime: CenterRuntime
  relay: RelayClient
  localRelay: LocalRelaySupervisor
  ingress: IngressManager
  control?: ControlServer
  close: () => Promise<void>
}

export async function startMcpCenter(options: McpCenterOptions = {}): Promise<McpCenterInstance> {
  if (options.homeDir?.trim()) {
    process.env.MCP_CENTER_HOME = path.resolve(options.homeDir.trim())
  }

  const enableControl = options.control ?? true
  const enableStdio = options.stdio ?? false
  const writeRuntimeInfo = options.writeRuntimeInfo ?? true
  const watchConfig = options.watchConfig ?? true
  const log = (msg: string) => {
    if (!options.silent) process.stderr.write(`${msg}\n`)
  }

  const plugins = new PluginHost(options.plugins ?? [policyGuardPlugin])
  const mcps = options.mcps ?? builtinMcps
  const configContext = { host: plugins, builtins: builtinDescriptors(mcps) }

  const activeStore =
    options.configStore ?? (options.configPath ? createFileConfigStore(options.configPath) : undefined)
  let base
  if (activeStore) {
    const loaded = await activeStore.load(configContext)
    const fallback = defaultConfig(configContext)
    if (loaded === null || loaded === undefined) {
      await activeStore.save(fallback)
      base = fallback
    } else {
      const normalized = normalizeConfig(loaded, fallback, configContext)
      const merged = mergeNewBuiltins(normalized.servers, configContext.builtins, normalized.removedBuiltins)
      if (merged.added.length > 0) {
        base = { ...normalized, servers: merged.servers, updatedAt: new Date().toISOString() }
        await activeStore.save(base)
      } else {
        base = normalized
      }
    }
  } else {
    base = loadConfig(configContext)
  }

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

  const runtime = new CenterRuntime(config, {
    pluginHost: plugins,
    mcps,
    configStore: activeStore,
    auditStore: options.auditStore,
    commandStore: options.commandStore
  })
  const oauthServer = new McpOAuthServer(runtime)
  const localRelay = new LocalRelaySupervisor(runtime)
  const relay = new RelayClient(runtime, { getDaemonSecret: () => localRelay.daemonSecret, oauth: oauthServer })
  const ingress = new IngressManager(runtime, localRelay)

  await runtime.start()
  log(
    `[mcp-center] 已注册 ${config.servers.length} 个 MCP、${runtime.config.endpoints.length} 个分组，` +
      `出口 ${runtime.allEndpoints().length} 个，全量 ${runtime.toolNames().length} 个工具`
  )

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
  if (enableStdio) {
    const endpointId = pickStdioEndpoint()
    stdioServer = await connectStdio(runtime, endpointId)
    runtime.onEvent((event) => {
      if (event.type !== 'catalog' || !stdioServer) return
      void notifyToolListChanged(stdioServer)
    })
    log(`[mcp-center] MCP stdio 已就绪（出口 ${endpointId ?? '全量'}，工作区 ${config.workspace}）`)
  }

  let control: ControlServer | undefined
  let runtimeInfoFile: string | undefined
  if (enableControl) {
    try {
      control = await startControlServer(runtime, relay, { ingress, localRelay }, oauthServer)
      log(`[mcp-center] 控制台 ${control.url}`)
      runtime.logger.log({
        level: 'info',
        tool: 'system',
        operation: 'read',
        message: `控制台已启动：${control.url}`
      })

      if (writeRuntimeInfo) {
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
      }
    } catch (error) {
      log(`[mcp-center] 控制台启动失败：${error instanceof Error ? error.message : String(error)}`)
      if (!enableStdio) {
        relay.disconnect()
        ingress.dispose()
        localRelay.dispose()
        runtime.shutdown()
        throw error
      }
    }
  }

  if (config.autoConnect) {
    if (enableControl && localRelay.get().local && !process.env.MCP_CENTER_NO_AUTO_RELAY) {
      const started = await localRelay.start()
      if (!started.running && started.lastError) {
        log(`[mcp-center] ${started.lastError}`)
      }
    }
    relay.connect()
    if (enableControl && localRelay.get().local && !process.env.MCP_CENTER_NO_AUTO_TUNNEL) {
      void ingress.autoStart()
    }
  }

  let configWatcher: fs.FSWatcher | undefined
  let reloadTimer: NodeJS.Timeout | undefined
  if (!enableControl && watchConfig && !options.configStore) {
    const cfgFile = path.resolve(
      options.configPath?.trim() || process.env.MCP_CENTER_CONFIG?.trim() || path.join(centerHome(), 'config.json')
    )
    const cfgDir = path.dirname(cfgFile)
    const cfgBase = path.basename(cfgFile)
    try {
      configWatcher = fs.watch(cfgDir, (_event, filename) => {
        if (filename && filename !== cfgBase) return
        if (reloadTimer) clearTimeout(reloadTimer)
        reloadTimer = setTimeout(() => {
          try {
            const reloaded = loadConfig(configContext, options.configPath)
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

  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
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
  }

  return {
    runtime,
    relay,
    localRelay,
    ingress,
    control,
    close
  }
}
