#!/usr/bin/env node
/**
 * 最小可用的 MCP stdio 上游，零依赖，只实现 e2e 与文档示例需要的四个方法。
 *
 * 协议是换行分隔的 JSON-RPC 2.0（MCP stdio 传输），所以不需要引入 SDK：
 *   node scripts/e2e/fixtures/echo-mcp.mjs
 *
 * 提供两个工具：
 *   echo { text }     原样回显
 *   add  { a, b }     返回两数之和
 */
const TOOLS = [
  {
    name: 'echo',
    description: '原样回显输入文本',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要回显的文本' } },
      required: ['text'],
      additionalProperties: false
    }
  },
  {
    name: 'add',
    description: '返回两个数字之和',
    inputSchema: {
      type: 'object',
      properties: { a: { type: 'number' }, b: { type: 'number' } },
      required: ['a', 'b'],
      additionalProperties: false
    }
  },
  {
    name: 'add_tool',
    description: '运行中新增一个 dynamic 工具，并上报 tools/list_changed',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  }
]

function notifyToolListChanged() {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}
`)
}

function text(value) {
  return { content: [{ type: 'text', text: value }] }
}

function call(name, args) {
  if (name === 'add_tool') {
    if (!TOOLS.some((tool) => tool.name === 'dynamic')) {
      TOOLS.push({
        name: 'dynamic',
        description: '运行中新增的工具，用于验证 tools/list_changed 传播',
        inputSchema: { type: 'object', properties: {} }
      })
      notifyToolListChanged()
    }
    return text('已新增 dynamic')
  }
  if (name === 'dynamic') return text('dynamic ok')
  if (name === 'echo') {
    if (typeof args?.text !== 'string') return { ...text('缺少参数 text'), isError: true }
    return text(args.text)
  }
  if (name === 'add') {
    const a = Number(args?.a)
    const b = Number(args?.b)
    if (!Number.isFinite(a) || !Number.isFinite(b)) return { ...text('参数 a / b 必须是数字'), isError: true }
    return text(String(a + b))
  }
  return { ...text(`未知工具：${name}`), isError: true }
}

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
}

function fail(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index = buffer.indexOf('\n')
  while (index >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    index = buffer.indexOf('\n')
    if (!line) continue

    let message
    try {
      message = JSON.parse(line)
    } catch {
      continue
    }
    // 通知没有 id，不需要回复。
    if (message.id === undefined || message.id === null) continue

    const { id, method, params } = message
    if (method === 'initialize') {
      reply(id, {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'echo-mcp', version: '1.0.0' }
      })
    } else if (method === 'ping') {
      reply(id, {})
    } else if (method === 'tools/list') {
      reply(id, { tools: TOOLS })
    } else if (method === 'tools/call') {
      reply(id, call(params?.name, params?.arguments ?? {}))
    } else {
      fail(id, -32601, `未实现的方法：${method}`)
    }
  }
})
process.stdin.on('end', () => process.exit(0))
