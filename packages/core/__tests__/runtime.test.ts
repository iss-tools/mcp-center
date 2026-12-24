import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultConfig } from '../src/config/index.js'
import { CenterRuntime } from '../src/runtime.js'
import { testHost } from './support/host.js'

let tmp: string
let originalHome: string | undefined

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-runtime-')))
  originalHome = process.env.MCP_CENTER_HOME
  process.env.MCP_CENTER_HOME = path.join(tmp, 'home')
})

afterEach(() => {
  if (originalHome === undefined) delete process.env.MCP_CENTER_HOME
  else process.env.MCP_CENTER_HOME = originalHome
  fs.rmSync(tmp, { recursive: true, force: true })
})

function createRuntime() {
  const config = defaultConfig({ host: testHost, builtins: [{ id: 'center', name: '中心诊断' }] }, tmp)
  return new CenterRuntime(config, { pluginHost: testHost, mcps: [] })
}

describe('CenterRuntime 安全与一致性修复', () => {
  it('center_info 的 describe() 不泄露全局 channel 或含 channel 参数的 mcpUrl', async () => {
    const runtime = createRuntime()
    await runtime.discovery.refresh('center')
    const result = await runtime.gateway.callTool('center__center_info', {})
    expect(result.isError).toBeFalsy()
    const text = (result.content[0] as { text: string }).text
    expect(text).not.toContain(runtime.config.channel)
    const parsed = JSON.parse(text) as { relay: Record<string, unknown> }
    expect(parsed.relay.channel).toBeUndefined()
    expect(parsed.relay.mcpUrl).toBeUndefined()
    expect(parsed.relay.state).toBe('disconnected')
    expect(parsed.relay.relayUrl).toBe(runtime.config.relayUrl)
  })

  it('addServer / addServers 拒绝与已有分组 id 冲突的 MCP，且回滚内存状态', () => {
    const runtime = createRuntime()
    runtime.addEndpoint({ id: 'coding', name: '编码', sources: ['center'], transports: ['http'] })

    expect(() => runtime.addServer({ id: 'coding', transport: 'stdio', command: 'node' })).toThrow(/分组/)
    expect(runtime.registry.get('coding')).toBeUndefined()

    expect(() =>
      runtime.addServers([
        { id: 'ok-srv', transport: 'stdio', command: 'node' },
        { id: 'all', transport: 'stdio', command: 'node' }
      ])
    ).toThrow(/分组/)
    expect(runtime.registry.get('ok-srv')).toBeUndefined()
    expect(runtime.registry.get('all')).toBeUndefined()
  })

  it('updateConfig 校验全局 channel 不与任何分组 channel 冲突', () => {
    const runtime = createRuntime()
    const ep = runtime.addEndpoint({
      id: 'coding',
      name: '编码',
      sources: ['center'],
      transports: ['http'],
      channel: 'group-secret-1234'
    })
    expect(() => runtime.updateConfig({ channel: ep.channel })).toThrow(/重复/)
  })

  it('saveConfig 失败时 addServer / updateServer / removeServer 自动回滚内存中的注册表与配置', () => {
    const runtime = createRuntime()
    const added = runtime.addServer({ id: 'demo', transport: 'stdio', command: 'node' })
    expect(runtime.registry.get('demo')).toBeDefined()

    // 把 MCP_CENTER_HOME 指向一个普通文件，使 saveConfig mkdirSync 抛出 EEXIST/ENOTDIR
    const blocker = path.join(tmp, 'not-a-dir')
    fs.writeFileSync(blocker, 'block')
    process.env.MCP_CENTER_HOME = path.join(blocker, 'nested')

    expect(() => runtime.addServer({ id: 'fail-add', transport: 'stdio', command: 'node' })).toThrow()
    expect(runtime.registry.get('fail-add')).toBeUndefined()
    expect(runtime.config.servers.some((item) => item.id === 'fail-add')).toBe(false)

    expect(() => runtime.updateServer(added.id, { name: 'should-rollback' })).toThrow()
    expect(runtime.registry.get(added.id)?.name).toBe(added.name)
    expect(runtime.config.servers.find((item) => item.id === added.id)?.name).toBe(added.name)

    expect(() => runtime.removeServer(added.id)).toThrow()
    expect(runtime.registry.get(added.id)).toBeDefined()
    expect(runtime.config.servers.some((item) => item.id === added.id)).toBe(true)
  })
})

describe('动态工作区与审批即时授权', () => {
  it('会话级信任目录按 sessionId 隔离，并在 clearSessionTrustedRoots 后清理', () => {
    const runtime = createRuntime()
    const dirA = path.join(tmp, 'proj-a')
    const dirB = path.join(tmp, 'proj-b')
    fs.mkdirSync(dirA, { recursive: true })
    fs.mkdirSync(dirB, { recursive: true })

    runtime.trustRootForSession('sess-1', dirA)
    runtime.trustRootForSession('sess-2', dirB)

    expect(runtime.getSessionTrustedRoots('sess-1')).toEqual([path.resolve(dirA)])
    expect(runtime.getSessionTrustedRoots('sess-2')).toEqual([path.resolve(dirB)])
    expect(runtime.getSessionTrustedRoots()).toEqual([])

    runtime.clearSessionTrustedRoots('sess-1')
    expect(runtime.getSessionTrustedRoots('sess-1')).toEqual([])
    expect(runtime.getSessionTrustedRoots('sess-2')).toEqual([path.resolve(dirB)])
  })

  it('resolveApproval 支持本会话信任目录与永久信任目录', async () => {
    const runtime = createRuntime()
    const projDir = path.join(tmp, 'external-proj')
    const filePath = path.join(projDir, 'src', 'index.ts')
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, 'export {}')

    // 本会话信任目录（针对文件路径，自动取其父目录）
    const req1 = runtime.approvals.request(
      {
        serverId: 'files',
        tool: 'fs_read',
        operation: 'read',
        cwd: tmp,
        arguments: { path: filePath },
        targetPath: filePath,
        reason: '目录外',
        sessionId: 'http:sess-a',
        clientSource: 'local'
      },
      5_000
    )
    expect(runtime.resolveApproval(req1.approval.id, true, { scope: 'session' })?.status).toBe('allowed')
    expect(await req1.wait).toBe(true)
    expect(runtime.getSessionTrustedRoots('http:sess-a')).toEqual([path.dirname(filePath)])

    // 永久信任目录（写入 policy-guard.roots 并持久化）
    const req2 = runtime.approvals.request(
      {
        serverId: 'files',
        tool: 'fs_write',
        operation: 'write',
        cwd: tmp,
        arguments: { path: projDir },
        targetPath: projDir,
        reason: '目录外',
        sessionId: 'http:sess-b',
        clientSource: 'local'
      },
      5_000
    )
    expect(runtime.resolveApproval(req2.approval.id, true, { scope: 'permanent' })?.status).toBe('allowed')
    expect(await req2.wait).toBe(true)
    const policy = runtime.config.plugins['policy-guard'] as
      { roots?: Array<{ path: string; mode: string }> } | undefined
    expect(policy?.roots?.some((r) => path.resolve(r.path) === path.resolve(projDir) && r.mode === 'rw')).toBe(true)
  })

  it('无 sessionId 的临时授权不会泄露给具名会话，且永久信任会将已有 ro 根原地升级为 rw', () => {
    const runtime = createRuntime()
    const defaultDir = path.join(tmp, 'default-only')
    const roDir = path.join(tmp, 'ro-proj')
    fs.mkdirSync(defaultDir, { recursive: true })
    fs.mkdirSync(roDir, { recursive: true })

    // 写入 __default__ 桶不应污染具名会话（尤其是 relay 远端会话）
    runtime.trustRootForSession(undefined, defaultDir)
    expect(runtime.getSessionTrustedRoots(undefined)).toEqual([path.resolve(defaultDir)])
    expect(runtime.getSessionTrustedRoots('relay:default')).toEqual([])

    // 预先把 roDir 配为 ro，再执行永久信任：应原地升级为 rw 且不重复
    runtime.updateConfig({
      plugins: {
        'policy-guard': {
          roots: [{ path: roDir, mode: 'ro' }]
        }
      }
    })
    runtime.trustRootPermanently(roDir)
    const policy = runtime.config.plugins['policy-guard'] as
      { roots?: Array<{ path: string; mode: string }> } | undefined
    const matched = (policy?.roots ?? []).filter((r) => path.resolve(r.path) === path.resolve(roDir))
    expect(matched).toHaveLength(1)
    expect(matched[0]?.mode).toBe('rw')
  })
})
