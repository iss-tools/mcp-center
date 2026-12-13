import { describe, expect, it } from 'vitest'
import { mcpUrlFor, parseRelayEndpoint, wsUrlFor } from '../src/index.js'

describe('parseRelayEndpoint', () => {
  it('本机地址判定为 local，默认端口按协议推导', () => {
    expect(parseRelayEndpoint('http://127.0.0.1:8787')).toEqual({
      origin: 'http://127.0.0.1:8787',
      port: 8787,
      local: true,
      secure: false
    })
    expect(parseRelayEndpoint('http://localhost')).toMatchObject({ port: 80, local: true })
    expect(parseRelayEndpoint('https://relay.example.com')).toMatchObject({ port: 443, local: false, secure: true })
  })

  it('容忍结尾斜杠与 /mcp 后缀，避免同一地址算出两个 origin', () => {
    for (const input of ['http://127.0.0.1:8787/', 'http://127.0.0.1:8787///', 'http://127.0.0.1:8787/mcp']) {
      expect(parseRelayEndpoint(input).origin).toBe('http://127.0.0.1:8787')
    }
  })

  it('缺协议时按 http 补全，IPv6 由 URL 自己归一', () => {
    expect(parseRelayEndpoint('127.0.0.1:9000').origin).toBe('http://127.0.0.1:9000')
    expect(parseRelayEndpoint('http://[::1]:9000')).toMatchObject({ local: true, port: 9000 })
  })

  it('无法解析时回退到本机默认值，而不是抛错', () => {
    expect(parseRelayEndpoint('')).toEqual({ origin: '', port: 8787, local: true, secure: false })
    expect(parseRelayEndpoint('http://')).toMatchObject({ port: 8787, local: true })
  })
})

describe('端点拼接', () => {
  it('mcp / ws 地址带上 channel，并去掉重复的 /mcp 与斜杠', () => {
    expect(mcpUrlFor('http://127.0.0.1:8787', 'abc123')).toBe('http://127.0.0.1:8787/mcp?channel=abc123')
    expect(mcpUrlFor('http://127.0.0.1:8787/', 'abc123')).toBe('http://127.0.0.1:8787/mcp?channel=abc123')
    expect(wsUrlFor('https://relay.example.com/mcp', 'abc123')).toBe('wss://relay.example.com/ws?channel=abc123')
  })

  it('传 endpoint 时拼上 &endpoint=，让一个频道承载多个出口', () => {
    expect(mcpUrlFor('https://relay.example.com', 'abc123', 'coding')).toBe(
      'https://relay.example.com/mcp?channel=abc123&endpoint=coding'
    )
    expect(mcpUrlFor('http://127.0.0.1:8787', 'abc123', '')).toBe('http://127.0.0.1:8787/mcp?channel=abc123')
  })

  it('channel 里的特殊字符会被转义，不会破坏查询串', () => {
    expect(mcpUrlFor('http://127.0.0.1:8787', 'a b&c=d')).toBe('http://127.0.0.1:8787/mcp?channel=a%20b%26c%3Dd')
  })
})
