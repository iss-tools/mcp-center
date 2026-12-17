import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import { cloudflaredBinDir, findExtractedBinary } from '../src/ingress/cloudflared.js'
import { IngressManager } from '../src/ingress/index.js'
import type { LocalRelaySupervisor } from '../src/ingress/local-relay.js'
import {
  attachTunnelCollector,
  buildTunnelArgs,
  explainFailure,
  isValidTunnelHostname,
  isValidTunnelName,
  summarizeOutput,
  tunnelConfigPath,
  validateTunnelHostname,
  validateTunnelName
} from '../src/ingress/tunnel.js'
import { outboundDispatcher, resetProxyCache } from '../src/proxied-fetch.js'

describe('summarizeOutput', () => {
  it('过滤启动噪音，优先挑最后一条错误', () => {
    const lines = [
      'Version 2026.1.0',
      'GOOS: darwin',
      'Settings: map[...]',
      'INF Starting metrics server',
      'INF +----------------------------+',
      'ERR Failed to create QUIC connection: timeout'
    ]
    expect(summarizeOutput(lines)).toBe('Failed to create QUIC connection: timeout')
  })

  it('没有错误行时回退到最后一条有效输出，并去掉日志级别前缀', () => {
    expect(summarizeOutput(['INF Registering tunnel', 'INF Connection registered'])).toBe('Connection registered')
  })

  it('去掉时间戳与日志级别前缀，并截断过长内容', () => {
    const long = `${'x'.repeat(400)}`
    const summary = summarizeOutput([`2026-12-12T06:00:00.000Z ERR ${long}`])
    expect(summary.startsWith('xxxx')).toBe(true)
    expect(summary.length).toBe(300)
  })

  it('全是噪音时返回空串，让调用方自己决定兜底文案', () => {
    expect(summarizeOutput(['Version 1', 'GOOS: linux', ''])).toBe('')
  })
})

describe('explainFailure', () => {
  it('429 限流给出等待或换固定域名的建议', () => {
    const text = explainFailure('ERR failed to request quick Tunnel: 429 Too Many Requests')
    expect(text).toContain('限流')
    expect(text).toContain('固定域名')
  })

  it('QUIC / 7844 被封给出放行端口或换隧道的建议', () => {
    const text = explainFailure('failed to dial to edge: connection to 198.41.192.7:7844 failed')
    expect(text).toContain('7844')
    expect(text).toContain('HTTP/2')
  })

  it('其它失败原样返回，不编造原因', () => {
    expect(explainFailure('some unexpected stderr')).toBe('some unexpected stderr')
  })
})

describe('MCP_CENTER_HOME 路径一致性', () => {
  it('cloudflared 二进制目录与 tunnel.yml 均跟随 MCP_CENTER_HOME', () => {
    const prev = process.env.MCP_CENTER_HOME
    process.env.MCP_CENTER_HOME = '/tmp/custom-mcp-home'
    try {
      expect(cloudflaredBinDir()).toBe(path.join('/tmp/custom-mcp-home', 'bin'))
      expect(tunnelConfigPath()).toBe(path.join('/tmp/custom-mcp-home', 'tunnel.yml'))
    } finally {
      if (prev === undefined) delete process.env.MCP_CENTER_HOME
      else process.env.MCP_CENTER_HOME = prev
    }
  })
})

describe('buildTunnelArgs 隔离默认 ~/.cloudflared/config.yml', () => {
  it('quick 隧道显式传入 --config 空配置，防止继承本机命名隧道的 ingress 404 规则', () => {
    const args = buildTunnelArgs({ origin: 'http://127.0.0.1:8787' }, undefined, 'http2', '/dev/null')
    const cfgIdx = args.indexOf('--config')
    expect(cfgIdx).toBeGreaterThan(-1)
    expect(args[cfgIdx + 1]).toBe('/dev/null')
    expect(args).toContain('--url')
    expect(args).toContain('http://127.0.0.1:8787')
    expect(args).toContain('http2')
  })

  it('named 隧道继续使用专属 tunnel.yml 与 run <tunnelName>', () => {
    const args = buildTunnelArgs(
      { origin: 'http://127.0.0.1:8787', hostname: 'mcp.example.com' },
      {
        origin: 'https://mcp.example.com',
        tunnelName: 'mcp-center',
        tunnelId: 'tid-1',
        configPath: '/tmp/tunnel.yml',
        credentialsPath: '/tmp/tid-1.json'
      },
      'quic'
    )
    expect(args).toEqual([
      'tunnel',
      '--config',
      '/tmp/tunnel.yml',
      '--no-autoupdate',
      '--loglevel',
      'info',
      '--metrics',
      '127.0.0.1:0',
      'run',
      'mcp-center'
    ])
  })
})

describe('hostname 与 tunnelName 严格校验（防 YAML / CLI 标志注入）', () => {
  it('接受合法的 RFC 1123 域名与隧道名称', () => {
    expect(isValidTunnelHostname('mcp.example.com')).toBe(true)
    expect(isValidTunnelHostname('a-1.sub.example-domain.org')).toBe(true)
    expect(validateTunnelHostname('  mcp.example.com  ')).toBe('mcp.example.com')

    expect(isValidTunnelName('mcp-center')).toBe(true)
    expect(isValidTunnelName('Tunnel_01')).toBe(true)
    expect(validateTunnelName('mcp-center')).toBe('mcp-center')
  })

  it('拒绝包含换行、空格、前导横杠、协议或超长的非法 hostname', () => {
    const badHosts = [
      '',
      '-bad.example.com',
      '--config=/etc/passwd',
      'mcp.example.com\n  - service: http://127.0.0.1:22',
      'mcp.example.com:443',
      'https://mcp.example.com',
      'mcp example.com',
      'singlelabel',
      'a..b.com',
      `${'a'.repeat(64)}.example.com`,
      `${'a.'.repeat(130)}com`
    ]
    for (const host of badHosts) {
      expect(isValidTunnelHostname(host), `expected invalid: ${JSON.stringify(host)}`).toBe(false)
      expect(() => validateTunnelHostname(host)).toThrow()
    }
  })

  it('拒绝非法 tunnelName（前导横杠、特殊字符、超长）', () => {
    const badNames = ['', '-evil', '--flag', 'bad name', 'bad/name', 'bad\nname', 'a'.repeat(65)]
    for (const name of badNames) {
      expect(isValidTunnelName(name), `expected invalid: ${JSON.stringify(name)}`).toBe(false)
      expect(() => validateTunnelName(name)).toThrow()
    }
  })
})

describe('attachTunnelCollector 无竞态输出采集与错误立即失败', () => {
  function fakeChild(): ChildProcess & { stdout: EventEmitter; stderr: EventEmitter } {
    const child = new EventEmitter() as ChildProcess & { stdout: EventEmitter; stderr: EventEmitter }
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    return child
  }

  it('URL 与 Registered tunnel connection 在同一块输出中到达时不会丢事件', async () => {
    const child = fakeChild()
    const collector = attachTunnelCollector(child)
    const urlPromise = collector.waitForUrl(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i, 5_000)

    child.stderr.emit(
      'data',
      Buffer.from('INF https://demo-test.trycloudflare.com\nINF Registered tunnel connection connIndex=0\n')
    )

    const url = await urlPromise
    expect(url).toBe('https://demo-test.trycloudflare.com')

    // 即使在 waitForUrl 之后才调用 waitForRegistration，也应立即命中已缓冲日志
    const registered = await collector.waitForRegistration(5_000)
    expect(registered).toBe(true)
    collector.detach()
  })

  it('child 触发 spawn error 时立即 reject，不等待 60s 超时', async () => {
    const child = fakeChild()
    const collector = attachTunnelCollector(child)
    const p = collector.waitForUrl(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i, 60_000)
    child.emit('error', new Error('ENOENT'))
    await expect(p).rejects.toThrow(/无法启动 cloudflared.*ENOENT/)
    collector.detach()
  })
})

describe('findExtractedBinary 递归查找与路径越界防护', () => {
  it('能找到嵌套子目录里的 cloudflared，并忽略指向目录外的符号链接', async () => {
    const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mcp-cf-extract-'))
    const outside = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'mcp-cf-outside-'))
    try {
      const outsideBin = path.join(outside, 'cloudflared')
      await fs.promises.writeFile(outsideBin, 'evil')
      await fs.promises.symlink(outsideBin, path.join(tmp, 'cloudflared'))

      // 只有越界符号链接时不应返回它
      expect(await findExtractedBinary(tmp, 'cloudflared')).toBeNull()

      // 真实嵌套子目录里的二进制应被找到
      const nestedDir = path.join(tmp, 'cloudflared-2026.1.0', 'bin')
      await fs.promises.mkdir(nestedDir, { recursive: true })
      const nestedBin = path.join(nestedDir, 'cloudflared')
      await fs.promises.writeFile(nestedBin, 'real')

      const found = await findExtractedBinary(tmp, 'cloudflared')
      expect(found).toBe(await fs.promises.realpath(nestedBin))
    } finally {
      await fs.promises.rm(tmp, { recursive: true, force: true })
      await fs.promises.rm(outside, { recursive: true, force: true })
    }
  })
})

describe('proxied-fetch 过滤非 http(s) 代理环境变量', () => {
  it('ALL_PROXY=socks5://... 不会破坏有效的 HTTPS_PROXY=http://...', () => {
    const keys = ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'] as const
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
    try {
      for (const k of keys) delete process.env[k]
      process.env.ALL_PROXY = 'socks5://127.0.0.1:7890'
      process.env.HTTPS_PROXY = 'http://127.0.0.1:7890'
      resetProxyCache()
      expect(outboundDispatcher()).toBeDefined()

      delete process.env.HTTPS_PROXY
      resetProxyCache()
      expect(outboundDispatcher()).toBeUndefined()
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
      }
      resetProxyCache()
    }
  })
})

describe('IngressManager.autoStart 启动自动隧道选择', () => {
  function makeManager(
    ingress: { mode: string; publicOrigin: string; hostname?: string },
    relayUrl = 'http://127.0.0.1:8787'
  ) {
    const runtime = {
      config: {
        relayUrl,
        channel: 'test-channel',
        ingress
      },
      setIngressStatus: vi.fn(),
      updateConfig: vi.fn(),
      logger: { log: vi.fn() }
    } as unknown as CenterRuntime
    const localRelay = {
      start: vi.fn(),
      get: vi.fn(() => ({ local: true, running: true }))
    } as unknown as LocalRelaySupervisor
    return new IngressManager(runtime, localRelay)
  }

  it('已配置命名隧道 hostname 时自动选择 named 隧道连接', async () => {
    const mgr = makeManager({ mode: 'cloudflare-named', publicOrigin: '', hostname: 'mcp.example.com' })
    const spy = vi.spyOn(mgr, 'start').mockResolvedValue(mgr.get())
    await mgr.autoStart()
    expect(spy).toHaveBeenCalledWith('mcp.example.com', 'named')
  })

  it('未配置命名隧道时自动申请随机 quick 临时域名', async () => {
    const mgr = makeManager({ mode: 'local', publicOrigin: '' })
    const spy = vi.spyOn(mgr, 'start').mockResolvedValue(mgr.get())
    await mgr.autoStart()
    expect(spy).toHaveBeenCalledWith(undefined, 'quick')
  })

  it('已配置 custom 自有公网入口时不覆盖', async () => {
    const mgr = makeManager({ mode: 'custom', publicOrigin: 'https://mcp.example.com' })
    const spy = vi.spyOn(mgr, 'start').mockResolvedValue(mgr.get())
    await mgr.autoStart()
    expect(spy).not.toHaveBeenCalled()
  })
})
