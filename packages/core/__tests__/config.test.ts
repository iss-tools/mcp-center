import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CommandHistoryStore, pruneExpiredCommands } from '../src/audit/commands.js'
import { AuditLogger, pruneExpiredLogs } from '../src/audit/logger.js'
import { defaultConfig, normalizeConfig, resolveDefaultWorkspace, type ConfigContext } from '../src/config/index.js'
import { defaultServers } from '../src/registry/normalize.js'
import { testHost } from './support/host.js'

const workspace = os.tmpdir()
const builtins = [
  { id: 'files', name: '文件工具集' },
  { id: 'git', name: 'Git 工具集' }
]
const ctx: ConfigContext = { host: testHost, builtins }

function base() {
  return defaultConfig(ctx, workspace)
}

function normalize(input: unknown, fallback = base()) {
  return normalizeConfig(input, fallback, ctx)
}

describe('配置归一化与迁移', () => {
  it('v1 的顶层 policy 搬进 plugins["policy-guard"]', () => {
    const next = normalize(
      { version: 1, policy: { enabled: false, mode: 'relaxed', roots: [{ path: '/srv', mode: 'ro' }] } },
      base()
    )
    const guard = next.plugins['policy-guard'] as { enabled: boolean; mode: string; roots: unknown[] }
    expect(guard.enabled).toBe(false)
    expect(guard.mode).toBe('relaxed')
    expect(guard.roots).toHaveLength(1)
    expect(next.version).toBe(4)
  })

  it('v2 没有 servers 时补上内置源，其余上游不受影响', () => {
    const next = normalize({ version: 2 }, base())
    expect(next.servers.map((entry) => entry.id)).toEqual(['files', 'git'])
    expect(next.servers.every((entry) => entry.transport === 'builtin')).toBe(true)
  })

  it('v3 的单条 local 按工厂装配拆成多个内置源', () => {
    const next = normalize(
      {
        version: 3,
        servers: [{ id: 'local', name: '本机执行器', transport: 'builtin', enabled: false, expose: true }]
      },
      base()
    )
    expect(next.servers.map((entry) => entry.id)).toEqual(['files', 'git'])
    // 开关与可见性跟着旧的那条走，升级不会把用户关掉的工具重新打开。
    expect(next.servers.every((entry) => entry.enabled === false)).toBe(true)
  })

  it('v3 没有 endpoints 时补一个全量出口', () => {
    const next = normalize({ version: 3 }, base())
    expect(next.endpoints).toHaveLength(1)
    expect(next.endpoints[0]).toMatchObject({ id: 'all', sources: '*', naming: 'auto', enabled: true })
    expect(next.endpoints[0].transports).toContain('stdio')
  })

  it('写坏的单条上游被跳过，合法条目照常保留', () => {
    const next = normalize(
      {
        servers: [
          { id: 'local', name: '本机执行器', transport: 'builtin' },
          { id: 'BAD ID', transport: 'stdio', command: 'node' },
          { id: 'no-command', transport: 'stdio' },
          { id: 'remote', transport: 'http', url: 'https://mcp.example.com/mcp' }
        ]
      },
      base()
    )
    expect(next.servers.map((entry) => entry.id)).toEqual(['files', 'git', 'remote'])
  })

  it('写坏的出口被跳过，合法的照常保留', () => {
    const next = normalize(
      {
        endpoints: [
          { id: 'coding', name: '编码', sources: ['files', 'git'], transports: ['http'] },
          { id: 'BAD ID', sources: '*' },
          { id: 'no-transport', sources: '*', transports: [] }
        ]
      },
      base()
    )
    expect(next.endpoints.map((endpoint) => endpoint.id)).toEqual(['coding'])
    expect(next.endpoints[0].sources).toEqual(['files', 'git'])
  })

  it('重复的出口 id 只保留第一条', () => {
    const next = normalize(
      {
        endpoints: [
          { id: 'coding', name: '编码', sources: ['files'] },
          { id: 'coding', name: '重复', sources: ['git'] }
        ]
      },
      base()
    )
    expect(next.endpoints).toHaveLength(1)
    expect(next.endpoints[0].name).toBe('编码')
  })

  it('旧的 trycloudflare relayUrl 转成公网入口，中继回到本机', () => {
    const next = normalize(
      { relayUrl: 'https://random-words.trycloudflare.com' },
      { ...base(), relayUrl: 'http://127.0.0.1:8787' }
    )
    expect(next.relayUrl).toBe('http://127.0.0.1:8787')
    expect(next.ingress).toMatchObject({
      mode: 'cloudflare-quick',
      publicOrigin: 'https://random-words.trycloudflare.com'
    })
  })

  it('非法 channel / 端口 / 超时回退到默认值并夹紧范围', () => {
    const fallback = base()
    const next = normalize(
      {
        channel: '短',
        uiPort: 80,
        approvalTimeoutMs: 1,
        shellTimeoutMs: 999_999,
        maxOutputChars: 10
      },
      fallback
    )
    expect(next.channel).toBe(fallback.channel)
    expect(next.uiPort).toBe(1024)
    expect(next.approvalTimeoutMs).toBe(5_000)
    expect(next.shellTimeoutMs).toBe(600_000)
    expect(next.maxOutputChars).toBe(2_000)
  })

  it('局部 patch 不会丢掉未提交的字段', () => {
    const fallback = { ...base(), autoConnect: false, approvalTimeoutMs: 90_000 }
    const next = normalize({ uiPort: 9000 }, fallback)
    expect(next.uiPort).toBe(9000)
    expect(next.autoConnect).toBe(false)
    expect(next.approvalTimeoutMs).toBe(90_000)
    expect(next.channel).toBe(fallback.channel)
  })

  it('默认注册表按装配的内置源生成，另有默认出口', () => {
    const now = '2026-01-01T00:00:00.000Z'
    const servers = defaultServers(now, builtins)
    expect(servers.map((entry) => entry.id)).toEqual(['files', 'git'])
    expect(servers[0]).toMatchObject({ transport: 'builtin', enabled: true, expose: true })

    const config = base()
    expect(config.endpoints.map((endpoint) => endpoint.id)).toEqual(['all'])
    expect(config.approvalSound).toBe(true)
  })

  it('桌面端异常 cwd 自动回退到用户主目录，普通项目目录保持不变', () => {
    const home = '/Users/tester'
    expect(resolveDefaultWorkspace('/', home)).toBe(home)
    expect(resolveDefaultWorkspace('/Applications/MCP Center.app/Contents/Resources', home)).toBe(home)
    expect(resolveDefaultWorkspace('/Users/tester/projects/demo', home)).toBe('/Users/tester/projects/demo')
  })

  it('approvalSound 支持通过配置开关持久化并保留默认值', () => {
    const muted = normalize({ approvalSound: false }, base())
    expect(muted.approvalSound).toBe(false)
    const kept = normalize({ uiPort: 9001 }, muted)
    expect(kept.approvalSound).toBe(false)
  })

  it('locale 默认 auto、theme 默认 auto，非法值回退，合法值保留', () => {
    const def = base()
    expect(def.locale).toBe('auto')
    expect(def.theme).toBe('auto')

    const valid = normalize({ locale: 'ja', theme: 'dark' }, def)
    expect(valid.locale).toBe('ja')
    expect(valid.theme).toBe('dark')

    const invalid = normalize({ locale: 'xx-YY', theme: 'neon' }, valid)
    expect(invalid.locale).toBe('ja')
    expect(invalid.theme).toBe('dark')
  })

  it('pruneExpiredLogs 仅删除超期审计日志，保留近期与非日志文件', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-logs-'))
    try {
      fs.writeFileSync(path.join(dir, 'audit-2026-10-01.jsonl'), '{}\n')
      fs.writeFileSync(path.join(dir, 'audit-2026-12-10.jsonl'), '{}\n')
      fs.writeFileSync(path.join(dir, 'notes.txt'), 'keep')

      const now = Date.parse('2026-12-12T00:00:00.000Z')
      expect(pruneExpiredLogs(dir, 30, now)).toBe(1)
      expect(fs.existsSync(path.join(dir, 'audit-2026-10-01.jsonl'))).toBe(false)
      expect(fs.existsSync(path.join(dir, 'audit-2026-12-10.jsonl'))).toBe(true)
      expect(fs.existsSync(path.join(dir, 'notes.txt'))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('normalizeConfig 保留已有的合法 updatedAt，避免外部热加载误判变化', () => {
    const stamp = '2026-06-01T12:00:00.000Z'
    const next = normalize({ updatedAt: stamp }, base())
    expect(next.updatedAt).toBe(stamp)
  })

  it('AuditLogger 按日期追加 NDJSON (.jsonl)，兼容读取旧版 .json 并拒绝非法日期格式', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-audit-jsonl-'))
    try {
      // 旧版 .json 仍可被 hydrate 读取
      fs.writeFileSync(
        path.join(dir, 'audit-2026-12-11.json'),
        JSON.stringify([
          {
            id: 'legacy-1',
            time: '2026-12-11T09:00:00.000Z',
            level: 'info',
            tool: 'legacy',
            operation: 'read',
            message: 'old'
          }
        ])
      )

      const writer = new AuditLogger(dir)
      writer.log({
        level: 'audit',
        tool: 'shell__sh_run',
        operation: 'execute',
        command: 'git status',
        time: '2026-12-12T10:00:00.000Z',
        message: '已执行命令'
      })
      // 非法日期格式不落盘（防路径穿越）
      writer.log({
        level: 'info',
        tool: 'system',
        operation: 'read',
        time: '../../etc/passwd',
        message: 'bad time'
      })
      writer.flush()

      const file = path.join(dir, 'audit-2026-12-12.jsonl')
      expect(fs.existsSync(file)).toBe(true)
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
      expect(lines).toHaveLength(1)
      expect((JSON.parse(lines[0]) as { command?: string }).command).toBe('git status')

      const reader = new AuditLogger(dir)
      expect(reader.hydrate()).toBe(2)
      expect(reader.recent(10)[0].command).toBe('git status')
      expect(reader.recent(10)[1].id).toBe('legacy-1')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('CommandHistoryStore 按日期存为 JSON，支持同 id 更新与按天清理', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-cmd-history-'))
    try {
      const store = new CommandHistoryStore(dir)
      store.record({
        id: 'job-1',
        time: '2026-12-12T08:00:00.000Z',
        updatedAt: '2026-12-12T08:00:00.000Z',
        command: 'pnpm dev',
        cwd: '/tmp/demo',
        mode: 'background',
        status: 'running'
      })
      store.record({
        id: 'job-1',
        time: '2026-12-12T08:00:00.000Z',
        updatedAt: '2026-12-12T08:00:05.000Z',
        command: 'pnpm dev',
        cwd: '/tmp/demo',
        mode: 'background',
        status: 'done',
        exitCode: 0,
        durationMs: 5000
      })
      store.record({
        id: 'cmd-old',
        time: '2026-10-01T08:00:00.000Z',
        updatedAt: '2026-10-01T08:00:01.000Z',
        command: 'echo old',
        cwd: '/tmp/demo',
        mode: 'foreground',
        status: 'done',
        exitCode: 0
      })
      store.flush()

      const todayFile = path.join(dir, '2026-12-12.json')
      const rawContent = fs.readFileSync(todayFile, 'utf8')
      // 紧凑 JSON：不含多行缩进
      expect(rawContent.trim().includes('\n')).toBe(false)
      const saved = JSON.parse(rawContent) as Array<{ id: string; status: string }>
      expect(saved).toHaveLength(1)
      expect(saved[0]).toMatchObject({ id: 'job-1', status: 'done' })
      expect(store.dates()).toEqual(['2026-12-12', '2026-10-01'])

      const now = Date.parse('2026-12-12T12:00:00.000Z')
      expect(pruneExpiredCommands(dir, 30, now)).toBe(1)
      expect(store.dates()).toEqual(['2026-12-12'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
