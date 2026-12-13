#!/usr/bin/env node
import { startRelayServer } from './server.js'

interface CliOptions {
  port: number
  host: string
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    port: Number(process.env.MCP_CENTER_RELAY_PORT ?? 8787),
    host: process.env.MCP_CENTER_RELAY_HOST ?? '127.0.0.1'
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--port' || arg === '-p') options.port = Number(argv[++i])
    else if (arg === '--host') options.host = argv[++i]
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(
        [
          'mcp-center-worker — 本机运行的 MCP 中继（按 channel 分房间转发 JSON-RPC）',
          '',
          '用法: mcp-center-worker [选项]',
          '  --port <port>   监听端口（默认 8787，也可用 MCP_CENTER_RELAY_PORT）',
          '  --host <host>   监听地址（默认 127.0.0.1，只对本机与隧道开放）',
          '  -h, --help      显示帮助',
          '',
          '提示: 需要公网访问请运行仓库根目录的 `npm run tunnel`。',
          ''
        ].join('\n')
      )
      process.exit(0)
    }
  }

  if (!Number.isInteger(options.port) || options.port <= 0 || options.port > 65_535) {
    throw new Error(`端口不合法：${options.port}`)
  }

  return options
}

const options = parseArgs(process.argv.slice(2))

const server = await startRelayServer({
  port: options.port,
  host: options.host,
  log: (line) => process.stderr.write(`[worker] ${line}\n`)
})

process.stdout.write(
  [
    `[mcp-center-worker] 本地中继已启动 ${server.url}`,
    `  MCP 端点  ${server.url}/mcp?channel=<channel>`,
    `  本地连接  ws://${server.host}:${server.port}/ws?channel=<channel>`,
    '  公网访问  npm run tunnel（自动申请 Cloudflare Tunnel 域名）',
    ''
  ].join('\n')
)

let shuttingDown = false
const shutdown = async () => {
  if (shuttingDown) return
  shuttingDown = true
  process.stderr.write('[mcp-center-worker] 正在关闭…\n')
  await server.close().catch(() => undefined)
  process.exit(0)
}

process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
