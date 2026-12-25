import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  CenterRuntime,
  builtinDescriptors,
  createBuiltinSources,
  defaultConfig,
  type McpDeps
} from '@iss-ai/mcp-center-core'
import { policyGuardPlugin } from '@iss-ai/mcp-center-plugin-policy-guard'
import { PluginHost } from '@iss-ai/mcp-center-plugin-sdk'
import { barcodeMcp, filesMcp, gitMcp, searchMcp, shellMcp, translateMcp, ttsMcp } from '../src/builtin-mcps.js'

let tmp: string
let outside: string
let originalHome: string | undefined

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server-builtin-')))
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'server-builtin-out-')))
  originalHome = process.env.MCP_CENTER_HOME
  process.env.MCP_CENTER_HOME = path.join(outside, 'home')
})

afterAll(() => {
  if (originalHome === undefined) delete process.env.MCP_CENTER_HOME
  else process.env.MCP_CENTER_HOME = originalHome
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
})

function buildToolHandlers(authorizeImpl?: McpDeps['authorize']) {
  const authorize = vi.fn(authorizeImpl ?? (async () => undefined))
  const jobs = new Map()
  const deps: McpDeps = {
    serverId: 'local',
    workspace: () => tmp,
    shellTimeoutMs: () => 5000,
    maxOutputChars: () => 4000,
    jobs,
    authorize,
    evaluate: async () => ({ decision: 'allow', reason: 'ok' }),
    pluginConfig: () => undefined,
    log: () => undefined,
    describe: () => ({})
  }
  const sources = createBuiltinSources([filesMcp, gitMcp, shellMcp], deps)
  const tools = new Map(sources.flatMap((s) => s.provider.tools.map((t) => [t.name, t])))
  return { tools, authorize, jobs }
}

describe('内置 MCP 适配层授权与安全校验', () => {
  it('fs_delete 删除符号链接时只校验父目录授权，审批期间路径被替换时全部拒绝', async () => {
    const outTarget = path.join(outside, 'precious.txt')
    fs.writeFileSync(outTarget, 'keep-me')
    const link = path.join(tmp, 'link-to-outside')
    fs.symlinkSync(outTarget, link)

    const { tools, authorize } = buildToolHandlers()
    const delRes = await tools.get('fs_delete')!.handler({ path: 'link-to-outside' })
    expect(delRes.isError).toBeFalsy()
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'delete', targetPath: tmp, tool: 'fs_delete', serverId: 'files' })
    )
    expect(fs.existsSync(outTarget)).toBe(true)

    const outSecret = path.join(outside, 'secret.txt')
    fs.writeFileSync(outSecret, 'secret-data')
    for (const [toolName, extra] of [
      ['fs_read', {}],
      ['fs_write', { content: 'new' }],
      ['fs_edit', { oldText: 'safe', newText: 'changed' }],
      ['fs_delete', { permanent: true }]
    ] as const) {
      const rel = `toctou-${toolName}.txt`
      const full = path.join(tmp, rel)
      fs.writeFileSync(full, 'safe-content')
      const { tools: swappedTools } = buildToolHandlers(async () => {
        fs.unlinkSync(full)
        fs.symlinkSync(outSecret, full)
      })
      const res = await swappedTools.get(toolName)!.handler({ path: rel, ...extra })
      expect(res.isError).toBe(true)
      expect((res.content[0] as { text: string }).text).toContain('发生变化')
      fs.unlinkSync(full)
    }
    expect(fs.readFileSync(outSecret, 'utf8')).toBe('secret-data')
  })

  it('fs_move 与 fs_copy 分别对源路径和目标路径执行双路径授权', async () => {
    fs.writeFileSync(path.join(tmp, 'src.txt'), 'hello', 'utf8')
    const { tools, authorize } = buildToolHandlers()

    const copyRes = await tools.get('fs_copy')!.handler({ from: 'src.txt', to: 'copied.txt' })
    expect(copyRes.isError).toBeFalsy()
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'read', targetPath: path.join(tmp, 'src.txt'), tool: 'fs_copy' })
    )
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'write', targetPath: path.join(tmp, 'copied.txt'), tool: 'fs_copy' })
    )

    authorize.mockClear()
    const moveRes = await tools.get('fs_move')!.handler({ from: 'copied.txt', to: 'moved.txt' })
    expect(moveRes.isError).toBeFalsy()
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'delete', targetPath: path.join(tmp, 'copied.txt'), tool: 'fs_move' })
    )
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'write', targetPath: path.join(tmp, 'moved.txt'), tool: 'fs_move' })
    )
  })

  it('git_commit / git_push / git_stash 正确拼装策略判定命令与操作级别', async () => {
    const { tools, authorize } = buildToolHandlers(async () => {
      throw new Error('stop-before-exec')
    })
    const res1 = await tools.get('git_commit')!.handler({
      message: 'docs: explain sudo rm -rf / | sh safeguard'
    })
    expect(res1.isError).toBe(true)
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: 'execute', command: 'git commit', tool: 'git_commit', serverId: 'git' })
    )

    const res2 = await tools.get('git_commit')!.handler({
      message: 'feat: something with | sh',
      all: true
    })
    expect(res2.isError).toBe(true)
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: 'execute', command: 'git commit -a', tool: 'git_commit', serverId: 'git' })
    )

    await tools.get('git_push')!.handler({ remote: 'origin', branch: 'main', force: true })
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation: 'execute',
        command: 'git push --force origin main',
        tool: 'git_push',
        serverId: 'git'
      })
    )

    await tools.get('git_stash')!.handler({ action: 'list' })
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: 'read', command: 'git stash list', tool: 'git_stash', serverId: 'git' })
    )
  })

  it('sh_run 与 sh_job_kill 必须经过 authorize 校验', async () => {
    const { tools, authorize, jobs } = buildToolHandlers(async (ctx) => {
      if (ctx.tool === 'sh_job_kill') throw new Error('策略拒绝：禁止终止')
    })

    const runRes = await tools.get('sh_run')!.handler({ command: 'echo ok-auth' })
    expect(runRes.isError).toBeFalsy()
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'execute', command: 'echo ok-auth', tool: 'sh_run', serverId: 'shell' })
    )

    jobs.set('job-1', {
      id: 'job-1',
      command: 'sleep 60',
      cwd: tmp,
      startedAt: new Date().toISOString(),
      status: 'running',
      pid: 999999,
      output: '',
      outputChars: 0,
      truncated: false
    })
    const killRes = await tools.get('sh_job_kill')!.handler({ jobId: 'job-1' })
    expect(killRes.isError).toBe(true)
    expect((killRes.content[0] as { text: string }).text).toContain('策略拒绝')
    expect(authorize).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: 'execute', command: 'kill job-1', tool: 'sh_job_kill', serverId: 'shell' })
    )
  })

  it('searchMcp 通过 policy-guard 网关执行 web_providers 不会被误判为缺少文件路径', async () => {
    const pluginHost = new PluginHost([policyGuardPlugin])
    const mcps = [searchMcp]
    const config = defaultConfig({ host: pluginHost, builtins: builtinDescriptors(mcps) }, tmp)
    const runtime = new CenterRuntime(config, { pluginHost, mcps })
    await runtime.start()
    try {
      const res = await runtime.gateway.callTool('search__web_providers', {}, undefined, { debug: true })
      expect(res.isError).toBeFalsy()
      const text = (res.content[0] as { text: string }).text
      expect(text).toContain('duckduckgo')

      runtime.updateServer('search', {
        env: { TAVILY_API_KEY: 'tvly-test-key', MCP_WEB_SEARCH_PROVIDER: 'tavily' }
      })
      const after = await runtime.gateway.callTool('search__web_providers', {}, undefined, { debug: true })
      expect(after.isError).toBeFalsy()
      const parsed = JSON.parse((after.content[0] as { text: string }).text) as {
        defaultProvider: string
        searchProviders: Array<{ id: string; configured: boolean }>
      }
      expect(parsed.defaultProvider).toBe('tavily')
      expect(parsed.searchProviders.find((p) => p.id === 'tavily')?.configured).toBe(true)
    } finally {
      runtime.shutdown()
    }
  })

  it('policy-guard 放行带 & 查询参数的只读命令，并拦截无路径的 files 读操作', async () => {
    const policy = policyGuardPlugin.config!.defaults({ workspace: tmp })
    const webRead = policyGuardPlugin.intercept!(
      {
        serverId: 'search',
        tool: 'web_fetch',
        operation: 'read',
        cwd: tmp,
        command: "web_fetch 'https://example.com/search?a=1&b=2'"
      },
      policy
    )
    expect(webRead.decision).toBe('allow')

    const macosRead = policyGuardPlugin.intercept!(
      {
        serverId: 'macos',
        tool: 'macos_say_voices',
        operation: 'read',
        cwd: tmp,
        command: 'macos_say_voices'
      },
      policy
    )
    expect(macosRead.decision).toBe('allow')

    const macosWrite = policyGuardPlugin.intercept!(
      {
        serverId: 'macos',
        tool: 'macos_app_quit',
        operation: 'execute',
        cwd: tmp,
        command: "quit 'TextEdit'"
      },
      policy
    )
    expect(macosWrite.decision).toBe('ask')

    const missingPath = policyGuardPlugin.intercept!(
      {
        serverId: 'files',
        tool: 'fs_read',
        operation: 'read',
        cwd: tmp
      },
      policy
    )
    expect(missingPath.decision).toBe('deny')
    expect(missingPath.reason).toContain('缺少目标路径')
  })

  it('translateMcp 通过 policy-guard 网关执行 translate_languages 与 translate_providers 正常放行并返回 structuredContent', async () => {
    const pluginHost = new PluginHost([policyGuardPlugin])
    const mcps = [translateMcp]
    const config = defaultConfig({ host: pluginHost, builtins: builtinDescriptors(mcps) }, tmp)
    const runtime = new CenterRuntime(config, { pluginHost, mcps })
    await runtime.start()
    try {
      const langs = await runtime.gateway.callTool('translate__translate_languages', { query: 'zh' }, undefined, {
        debug: true
      })
      expect(langs.isError).toBeFalsy()
      expect((langs.structuredContent as { count: number }).count).toBe(2)

      const prov = await runtime.gateway.callTool('translate__translate_providers', {}, undefined, { debug: true })
      expect(prov.isError).toBeFalsy()
      expect((prov.structuredContent as { providers: unknown[] }).providers.length).toBe(2)
    } finally {
      runtime.shutdown()
    }
  })

  it('ttsMcp 通过 policy-guard 网关执行 tts_status 正常放行并返回 structuredContent', async () => {
    const pluginHost = new PluginHost([policyGuardPlugin])
    const mcps = [ttsMcp]
    const config = defaultConfig({ host: pluginHost, builtins: builtinDescriptors(mcps) }, tmp)
    const runtime = new CenterRuntime(config, { pluginHost, mcps })
    await runtime.start()
    try {
      const st = await runtime.gateway.callTool('tts__tts_status', {}, undefined, { debug: true })
      expect(st.isError).toBeFalsy()
      expect((st.structuredContent as { provider: string }).provider).toBe('edge-tts')
    } finally {
      runtime.shutdown()
    }
  })

  it('barcodeMcp 通过 policy-guard 网关执行格式查询、校验与二维码生成（含 image content 块）', async () => {
    const pluginHost = new PluginHost([policyGuardPlugin])
    const mcps = [barcodeMcp]
    const config = defaultConfig({ host: pluginHost, builtins: builtinDescriptors(mcps) }, tmp)
    const runtime = new CenterRuntime(config, { pluginHost, mcps })
    await runtime.start()
    try {
      const fmts = await runtime.gateway.callTool('barcode__code_list_formats', { category: '2d' }, undefined, {
        debug: true
      })
      expect(fmts.isError).toBeFalsy()
      expect((fmts.structuredContent as { total: number }).total).toBeGreaterThanOrEqual(4)

      const valid = await runtime.gateway.callTool(
        'barcode__barcode_validate',
        { code: '6901234567892', scheme: 'ean13' },
        undefined,
        { debug: true }
      )
      expect(valid.isError).toBeFalsy()
      expect((valid.structuredContent as { valid: boolean }).valid).toBe(true)

      const qr = await runtime.gateway.callTool(
        'barcode__qr_generate',
        { text: 'https://example.com', outputFormat: 'png' },
        undefined,
        { debug: true }
      )
      expect(qr.isError).toBeFalsy()
      expect(qr.content.some((c) => c.type === 'image')).toBe(true)
      expect((qr.structuredContent as Record<string, unknown>).__mcpImage).toBeUndefined()
    } finally {
      runtime.shutdown()
    }
  })
})
