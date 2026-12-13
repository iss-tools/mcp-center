import { describe, expect, it } from 'vitest'
import { addressesFor } from '../src/lib/addresses'
import type { RuntimeStatus } from '../src/types'

function makeStatus(overrides: Partial<RuntimeStatus> = {}): RuntimeStatus {
  return {
    version: '0.1.0',
    startedAt: '2026-01-01T00:00:00.000Z',
    workspace: '/tmp',
    uiPort: 8899,
    localApi: 'http://127.0.0.1:8899',
    configPath: '/tmp/config.json',
    toolCount: 1,
    serverCount: 1,
    readyServers: 1,
    pendingApprovals: 0,
    relay: {
      state: 'connected',
      relayUrl: 'http://127.0.0.1:8787',
      channel: 'master-secret-channel',
      mcpUrl: 'http://127.0.0.1:8787/mcp?channel=master-secret-channel',
      reconnects: 0
    },
    localRelay: {
      url: 'http://127.0.0.1:8787',
      port: 8787,
      local: true,
      running: true,
      managed: true
    },
    ingress: {
      mode: 'cloudflare-quick',
      state: 'running',
      publicOrigin: 'https://demo.trycloudflare.com',
      mcpUrl: 'https://demo.trycloudflare.com/mcp?channel=master-secret-channel',
      managed: true
    },
    exposure: {
      public: true,
      origin: 'https://demo.trycloudflare.com',
      toolCount: 1,
      highRiskTools: []
    },
    ...overrides
  }
}

describe('addressesFor', () => {
  it('分组有独立 channel 时仅使用专属 channel，不泄露全局主 channel', () => {
    const addrs = addressesFor(makeStatus(), 'team-a', 'dedicated-group-secret')
    expect(addrs.local).toBe('http://127.0.0.1:8899/mcp/team-a')
    expect(addrs.relay).toBe('https://demo.trycloudflare.com/mcp?channel=dedicated-group-secret')
    expect(addrs.relay).not.toContain('master-secret-channel')
    expect(addrs.public).toBe(true)
  })

  it('无独立 channel 时回退到主 channel + endpoint 参数', () => {
    const addrs = addressesFor(makeStatus(), 'builtin')
    expect(addrs.local).toBe('http://127.0.0.1:8899/mcp/builtin')
    expect(addrs.relay).toBe('https://demo.trycloudflare.com/mcp?channel=master-secret-channel&endpoint=builtin')
  })
})
