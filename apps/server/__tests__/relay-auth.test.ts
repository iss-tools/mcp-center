import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CenterRuntime, defaultConfig } from '@iss-ai/mcp-center-core'
import { PluginHost } from '@iss-ai/mcp-center-plugin-sdk'
import { McpOAuthServer } from '../src/oauth/server.js'
import { RelayClient } from '../src/transports/relay-client.js'

describe('RelayClient 统一 API Key / OAuth 鉴权', () => {
  let tmp: string
  let originalHome: string | undefined

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-relay-auth-')))
    originalHome = process.env.MCP_CENTER_HOME
    process.env.MCP_CENTER_HOME = path.join(tmp, 'home')
  })

  afterEach(() => {
    if (originalHome === undefined) delete process.env.MCP_CENTER_HOME
    else process.env.MCP_CENTER_HOME = originalHome
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  function setup(mode: 'local-open' | 'required' | 'none' = 'local-open') {
    const host = new PluginHost([])
    const base = defaultConfig({ host, builtins: [{ id: 'center', name: '中心诊断' }] }, tmp)
    const runtime = new CenterRuntime(
      { ...base, defaultExitAuth: { mode, allowOAuth: true } },
      { pluginHost: host, mcps: [] }
    )
    const oauth = new McpOAuthServer(runtime, { filePath: path.join(tmp, 'oauth.json') })
    const client = new RelayClient(runtime, { oauth })
    const sent: Array<Record<string, unknown>> = []
    ;(
      client as unknown as { socket: { readyState: number; bufferedAmount: number; send: (d: string) => void } }
    ).socket = {
      readyState: 1,
      bufferedAmount: 0,
      send: (data: string) => {
        sent.push(JSON.parse(data) as Record<string, unknown>)
      }
    }
    const dispatch = async (msg: Record<string, unknown>) => {
      await (client as unknown as { handleMessage: (m: Record<string, unknown>) => Promise<void> }).handleMessage(msg)
      for (let i = 0; i < 20; i += 1) {
        if (sent.some((item) => item.rid === msg.rid)) break
        await new Promise((r) => setTimeout(r, 5))
      }
    }
    return { runtime, oauth, client, sent, dispatch }
  }

  it('默认 local-open 模式下中继请求缺少凭证返回 401，携带有效 API Key 放行并返回工具列表', async () => {
    const { runtime, sent, dispatch } = setup('local-open')
    await runtime.discovery.refresh('center')
    const { token } = runtime.createApiKey({ name: 'Relay Key', scopes: ['read', 'invoke'] })

    await dispatch({
      type: 'request',
      rid: 'r-unauth',
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    })
    expect(sent[0]?.httpStatus).toBe(401)
    expect((sent[0]?.httpHeaders as Record<string, string>)?.['www-authenticate']).toContain('Bearer')

    await dispatch({
      type: 'request',
      rid: 'r-ok',
      headers: { authorization: `Bearer ${token}` },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    })
    const okResp = sent.find((item) => item.rid === 'r-ok')
    expect(okResp?.httpStatus).toBeUndefined()
    const tools = ((okResp?.payload as { result?: { tools?: Array<{ name: string }> } })?.result?.tools ?? []).map(
      (t) => t.name
    )
    expect(tools).toContain('center__center_info')
  })

  it('API Key 限制出口时访问未授权出口返回 403，访问已授权出口正常放行', async () => {
    const { runtime, sent, dispatch } = setup('required')
    await runtime.discovery.refresh('center')
    runtime.addEndpoint({ id: 'coding', name: '编码', sources: ['center'], transports: ['http'] })
    const { token } = runtime.createApiKey({ name: 'Coding Only', scopes: ['read'], endpoints: ['coding'] })

    await dispatch({
      type: 'request',
      rid: 'r-deny',
      headers: { 'x-api-key': token },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    })
    expect(sent.find((item) => item.rid === 'r-deny')?.httpStatus).toBe(403)

    await dispatch({
      type: 'request',
      rid: 'r-allow',
      endpoint: 'coding',
      headers: { 'x-api-key': token },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' }
    })
    const allowResp = sent.find((item) => item.rid === 'r-allow')
    expect(allowResp?.httpStatus).toBeUndefined()
    const tools = ((allowResp?.payload as { result?: { tools?: Array<{ name: string }> } })?.result?.tools ?? []).map(
      (t) => t.name
    )
    expect(tools).toContain('center_info')
  })

  it('defaultExitAuth 为 none 时允许中继匿名访问', async () => {
    const { runtime, sent, dispatch } = setup('none')
    await runtime.discovery.refresh('center')

    await dispatch({
      type: 'request',
      rid: 'r-anon',
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' }
    })
    const resp = sent.find((item) => item.rid === 'r-anon')
    expect(resp?.httpStatus).toBeUndefined()
    expect((resp?.payload as { result?: { tools?: unknown[] } })?.result?.tools?.length).toBeGreaterThan(0)
  })
})
