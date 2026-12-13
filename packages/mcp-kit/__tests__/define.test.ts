import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  adaptToolMap,
  authorizePath,
  createMcpProvider,
  defineMcpPackage,
  defineTool,
  ok,
  shellQuote,
  type McpDeps
} from '../src/index.js'

let tmp: string
let outside: string

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-kit-define-')))
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-kit-out-')))
})

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
  fs.rmSync(outside, { recursive: true, force: true })
})

function createDeps(overrides: Partial<McpDeps> = {}): McpDeps {
  return {
    serverId: 'demo',
    workspace: () => tmp,
    shellTimeoutMs: () => 5000,
    maxOutputChars: () => 4000,
    jobs: new Map(),
    authorize: async () => undefined,
    evaluate: async () => ({ decision: 'allow', reason: 'ok' }),
    pluginConfig: () => undefined,
    log: () => undefined,
    describe: () => ({}),
    ...overrides
  }
}

describe('mcp-kit 声明式工具与授权封装', () => {
  it('defineTool + defineMcpPackage 可被 createMcpProvider 注册并记录审计日志', async () => {
    const echoTool = defineTool({
      name: 'demo_echo',
      description: '回显文本',
      shape: { text: z.string() },
      operation: 'read',
      async execute(args) {
        return ok(`echo:${args.text}`)
      }
    })

    const pkg = defineMcpPackage({
      id: 'demo',
      name: '示例工具集',
      guardFields: ['operation'],
      tools: [echoTool]
    })

    const log = vi.fn()
    const provider = createMcpProvider([pkg], createDeps({ log }))
    expect(pkg.tools).toEqual([echoTool])
    expect(provider.tools.map((item) => item.name)).toEqual(['demo_echo'])

    const result = await provider.tools[0].handler({ text: 'hello' })
    expect(result.isError).toBeFalsy()
    expect((result.content[0] as { text: string }).text).toBe('echo:hello')
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'info',
        tool: 'demo_echo',
        serverId: 'demo',
        operation: 'read'
      })
    )
  })

  it('adaptToolMap 自动包装普通返回值与异常并触发前置钩子', async () => {
    const toolMap = {
      demo_sum: {
        schema: {
          name: 'demo_sum',
          description: '求和',
          operation: 'read' as const,
          shape: { a: z.number(), b: z.number() }
        },
        handler: (args: { a: number; b: number }, ctx: { bias: number }) => ({ sum: args.a + args.b + ctx.bias })
      },
      demo_fail: {
        schema: {
          name: 'demo_fail',
          description: '抛错',
          operation: 'read' as const,
          shape: {}
        },
        handler: () => {
          throw new Error('boom')
        }
      }
    }

    const beforeExecute = vi.fn(async () => undefined)
    const pkg = adaptToolMap(toolMap, {
      id: 'demo',
      name: '示例',
      createContext: () => ({ bias: 10 }),
      beforeExecute
    })
    const provider = createMcpProvider([pkg], createDeps())

    const sumRes = await provider.tools[0].handler({ a: 2, b: 3 })
    expect(sumRes.isError).toBeFalsy()
    expect(JSON.parse((sumRes.content[0] as { text: string }).text)).toEqual({ sum: 15 })
    expect(beforeExecute).toHaveBeenCalledTimes(1)

    const failRes = await provider.tools[1].handler({})
    expect(failRes.isError).toBe(true)
    expect((failRes.content[0] as { text: string }).text).toContain('boom')
  })

  it('authorizePath 在审批期间路径被符号链接替换时返回拒绝结果', async () => {
    const file = path.join(tmp, 'target.txt')
    const secret = path.join(outside, 'secret.txt')
    fs.writeFileSync(file, 'safe')
    fs.writeFileSync(secret, 'secret')

    const deps = createDeps({
      authorize: async () => {
        fs.unlinkSync(file)
        fs.symlinkSync(secret, file)
      }
    })

    const res = await authorizePath(deps, {
      rawPath: 'target.txt',
      operation: 'read',
      tool: 'fs_read',
      actionLabel: '读取'
    })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.result.isError).toBe(true)
      expect((res.result.content[0] as { text: string }).text).toContain('发生变化')
    }
    fs.unlinkSync(file)
  })

  it('shellQuote 正确转义含空格和引号的参数', () => {
    expect(shellQuote('plain')).toBe('plain')
    expect(shellQuote('hello world')).toBe("'hello world'")
    expect(shellQuote("it's")).toBe("'it'\\''s'")
  })
})
