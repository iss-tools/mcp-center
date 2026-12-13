#!/usr/bin/env node
/**
 * 声明了「三类能力面」的最小 MCP stdio 上游：tools + resources + prompts。
 *
 * 用来验证控制台详情页的 tab，以及发现层对 resources / prompts 的采集。
 * 协议是换行分隔的 JSON-RPC 2.0，零依赖：
 *   node scripts/e2e/fixtures/rich-mcp.mjs
 */
const TOOLS = [
  {
    name: 'search',
    description: '在示例知识库里搜索（假实现，只回显查询）',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索词' },
        limit: { type: 'number', description: '最多返回几条', default: 5 }
      },
      required: ['query'],
      additionalProperties: false
    }
  }
]

const RESOURCES = [
  {
    uri: 'mem://handbook/getting-started',
    name: 'getting-started',
    title: '上手指南',
    description: '演示用资源：一份静态文档',
    mimeType: 'text/markdown'
  },
  {
    uri: 'mem://handbook/faq',
    name: 'faq',
    title: '常见问题',
    mimeType: 'text/markdown'
  }
]

const PROMPTS = [
  {
    name: 'summarize',
    title: '摘要',
    description: '把一段文本压缩成三句话',
    arguments: [
      { name: 'text', description: '待摘要的正文', required: true },
      { name: 'style', description: '语气，默认中性' }
    ]
  }
]

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
}

function fail(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`)
}

function text(value) {
  return { content: [{ type: 'text', text: value }] }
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
    if (message.id === undefined || message.id === null) continue

    const { id, method, params } = message
    if (method === 'initialize') {
      reply(id, {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: { name: 'rich-mcp', version: '1.0.0' }
      })
    } else if (method === 'ping') {
      reply(id, {})
    } else if (method === 'tools/list') {
      reply(id, { tools: TOOLS })
    } else if (method === 'tools/call') {
      reply(id, text(`已搜索：${String(params?.arguments?.query ?? '')}`))
    } else if (method === 'resources/list') {
      reply(id, { resources: RESOURCES })
    } else if (method === 'resources/templates/list') {
      reply(id, { resourceTemplates: [] })
    } else if (method === 'prompts/list') {
      reply(id, { prompts: PROMPTS })
    } else {
      fail(id, -32601, `未实现的方法：${method}`)
    }
  }
})
process.stdin.on('end', () => process.exit(0))
