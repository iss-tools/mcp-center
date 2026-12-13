import { describe, expect, it } from 'vitest'
import { parseMcpConfig, slugifyId, toMcpServersConfig } from '../src/lib/mcp-import'

describe('粘贴 MCP 配置', () => {
  it('认 Claude Desktop 的 mcpServers，stdio 与 http 同时识别', () => {
    const { mcps, problems } = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'] },
          weather: { type: 'http', url: 'https://mcp.example.com/weather' }
        }
      })
    )

    expect(problems).toEqual([])
    expect(mcps).toHaveLength(2)
    expect(mcps[0]).toMatchObject({
      id: 'filesystem',
      name: 'filesystem',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp']
    })
    expect(mcps[1]).toMatchObject({ id: 'weather', transport: 'http', url: 'https://mcp.example.com/weather' })
  })

  it('认 VS Code 的 servers 与 type: stdio', () => {
    const { mcps } = parseMcpConfig(
      JSON.stringify({ servers: { git: { type: 'stdio', command: 'uvx', args: 'mcp-server-git' } } })
    )
    expect(mcps).toHaveLength(1)
    expect(mcps[0]).toMatchObject({ id: 'git', transport: 'stdio', command: 'uvx', args: ['mcp-server-git'] })
  })

  it('无包裹的单条配置与数组都认', () => {
    const single = parseMcpConfig(JSON.stringify({ name: 'My Echo', command: 'node', args: ['echo.mjs'] }))
    expect(single.mcps[0]).toMatchObject({ id: 'my-echo', name: 'My Echo', transport: 'stdio' })

    const list = parseMcpConfig(JSON.stringify([{ name: 'a-tool', url: 'https://a.example/mcp' }]))
    expect(list.mcps[0]).toMatchObject({ id: 'a-tool', transport: 'http' })
  })

  it('顶层直接是名字到配置的映射', () => {
    const { mcps } = parseMcpConfig(JSON.stringify({ deepwiki: { url: 'https://mcp.deepwiki.com/mcp' } }))
    expect(mcps).toHaveLength(1)
    expect(mcps[0].id).toBe('deepwiki')
  })

  it('env 与 headers 取字符串值，sse 按声明识别', () => {
    const { mcps } = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          gh: { command: 'gh-mcp', env: { TOKEN: 'abc', DEBUG: 1 } },
          legacy: { type: 'sse', url: 'https://legacy.example/sse', headers: { Authorization: 'Bearer x' } }
        }
      })
    )
    expect(mcps[0].env).toEqual({ TOKEN: 'abc', DEBUG: '1' })
    expect(mcps[1].transport).toBe('sse')
    expect(mcps[1].headers).toEqual({ Authorization: 'Bearer x' })
  })

  it('既没 command 也没 url 的条目被跳过，并说明原因', () => {
    const { mcps, problems } = parseMcpConfig(
      JSON.stringify({ mcpServers: { broken: { description: '忘了写命令' }, ok: { command: 'node' } } })
    )
    expect(mcps.map((item) => item.id)).toEqual(['ok'])
    expect(problems.join()).toContain('broken')
  })

  it('非法 JSON 只报一个问题，不抛异常', () => {
    const { mcps, problems } = parseMcpConfig('{ mcpServers: ')
    expect(mcps).toEqual([])
    expect(problems[0]).toMatch(/不是合法 JSON|Invalid JSON/)
  })

  it('同一批里 id 撞名时自动加序号，且超长 id 先截断再查重不超 32 位', () => {
    const { mcps } = parseMcpConfig(
      JSON.stringify([
        { name: 'fs', command: 'a' },
        { name: 'fs', command: 'b' }
      ])
    )
    expect(mcps.map((item) => item.id)).toEqual(['fs', 'fs-2'])

    const longName = 'a'.repeat(32)
    const batch = Array.from({ length: 11 }, (_, idx) => ({ name: longName, command: `cmd-${idx}` }))
    const longResult = parseMcpConfig(JSON.stringify(batch))
    const ids = longResult.mcps.map((item) => item.id)
    expect(new Set(ids).size).toBe(11)
    for (const id of ids) {
      expect(id.length).toBeLessThanOrEqual(32)
      expect(/^[a-z][a-z0-9-]{1,31}$/.test(id)).toBe(true)
    }
    expect(ids[0]).toBe('a'.repeat(32))
    expect(ids[1]).toBe(`${'a'.repeat(30)}-2`)
    expect(ids[9]).toBe(`${'a'.repeat(29)}-10`)
    expect(ids[10]).toBe(`${'a'.repeat(29)}-11`)
  })

  it('保留 description 字段', () => {
    const { mcps } = parseMcpConfig(
      JSON.stringify({
        mcpServers: {
          fs: { command: 'npx', args: ['-y', 'fs-mcp'], description: '  Local files  ' }
        }
      })
    )
    expect(mcps[0].description).toBe('Local files')
  })
})

describe('id 归一化', () => {
  it('把中文、空格、大写压成合法 id', () => {
    expect(slugifyId('My Server 2')).toBe('my-server-2')
    expect(slugifyId('文件工具')).toBe('mcp')
    expect(slugifyId('123')).toBe('m123')
    expect(slugifyId('A')).toBe('ax')
  })

  it('输出一定符合注册项的 id 规则', () => {
    const pattern = /^[a-z][a-z0-9-]{1,31}$/
    for (const raw of ['My Server', '123', 'a', '文件工具', '-x-', 'a'.repeat(80)]) {
      expect(pattern.test(slugifyId(raw))).toBe(true)
    }
  })
})

describe('反向生成接入片段', () => {
  it('stdio 始终输出 MCP Center HTTP 出口，不泄露上游 command / args / env', () => {
    const config = JSON.parse(toMcpServersConfig({ id: 'fs', transport: 'stdio' }, 'http://127.0.0.1:8899/mcp/fs'))
    expect(config).toEqual({
      mcpServers: { fs: { type: 'http', url: 'http://127.0.0.1:8899/mcp/fs' } }
    })
  })

  it('sse 上游也输出 type: http 指向 MCP Center Streamable HTTP 出口', () => {
    const config = JSON.parse(
      toMcpServersConfig({ id: 'legacy', transport: 'sse' }, 'http://127.0.0.1:8899/mcp/legacy')
    )
    expect(config.mcpServers.legacy).toEqual({ type: 'http', url: 'http://127.0.0.1:8899/mcp/legacy' })
  })

  it('http 输出 type: http 与出口 url', () => {
    const config = JSON.parse(toMcpServersConfig({ id: 'w', transport: 'http' }, 'http://127.0.0.1:8899/mcp/w'))
    expect(config.mcpServers.w).toEqual({ type: 'http', url: 'http://127.0.0.1:8899/mcp/w' })
  })
})
