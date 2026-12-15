#!/usr/bin/env node
import { startMcpCenter, type McpCenterOptions } from './app.js'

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

export function parseCliArgs(argv: string[]): McpCenterOptions {
  const options: McpCenterOptions = { control: true, stdio: true, relay: null }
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

export async function runCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  const options = parseCliArgs(argv)
  let instance: Awaited<ReturnType<typeof startMcpCenter>>
  try {
    instance = await startMcpCenter(options)
  } catch {
    process.exit(1)
  }

  let shuttingDown = false
  const shutdown = async () => {
    if (shuttingDown) return
    shuttingDown = true
    process.stderr.write('[mcp-center] 正在关闭…\n')
    await instance.close()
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
}

void runCli()
