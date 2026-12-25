import { adaptToolMap, createMcpProvider, type McpDeps } from '@iss-ai/mcp-center-mcp-kit'
import type { ServerEntry } from '@iss-ai/mcp-center-shared'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { LocalUpstream } from '../src/upstream/local.js'

const dummyEntry: ServerEntry = {
  id: 'test-builtin',
  name: 'test-builtin',
  enabled: true,
  transport: { type: 'builtin', kind: 'search' }
}

const dummyDeps = { log: () => {} } as unknown as McpDeps

describe('LocalUpstream outputSchema & structuredContent', () => {
  it('exposes JSON Schema outputSchema and returns structuredContent for plain object results', async () => {
    const pkg = adaptToolMap(
      {
        get_item: {
          schema: {
            name: 'get_item',
            description: 'returns structured object',
            operation: 'read',
            shape: { id: z.string() },
            outputShape: {
              id: z.string(),
              count: z.number().int(),
              tags: z.array(z.string())
            }
          },
          handler: async ({ id }: { id: string }) => ({ id, count: 2, tags: ['a', 'b'] })
        },
        echo_text: {
          schema: {
            name: 'echo_text',
            description: 'returns plain string',
            operation: 'read',
            shape: { text: z.string() }
          },
          handler: async ({ text }: { text: string }) => `echo: ${text}`
        }
      },
      {
        id: 'test-builtin',
        name: 'Test Builtin',
        createContext: () => ({})
      }
    )

    const provider = createMcpProvider([pkg], dummyDeps)
    const upstream = new LocalUpstream(dummyEntry, provider)
    const tools = await upstream.listTools()

    const getItem = tools.find((t) => t.name === 'get_item')
    expect(getItem?.outputSchema).toMatchObject({
      type: 'object',
      properties: {
        id: { type: 'string' },
        count: { type: 'integer' },
        tags: { type: 'array', items: { type: 'string' } }
      }
    })

    const echoText = tools.find((t) => t.name === 'echo_text')
    expect(echoText?.outputSchema).toBeUndefined()

    const objRes = await upstream.callTool('get_item', { id: 'x1' })
    expect(objRes.isError).toBeUndefined()
    expect(objRes.structuredContent).toEqual({ id: 'x1', count: 2, tags: ['a', 'b'] })
    expect(objRes.content).toEqual([
      { type: 'text', text: JSON.stringify({ id: 'x1', count: 2, tags: ['a', 'b'] }, null, 2) }
    ])

    const strRes = await upstream.callTool('echo_text', { text: 'hello' })
    expect(strRes.isError).toBeUndefined()
    expect(strRes.structuredContent).toBeUndefined()
    expect(strRes.content).toEqual([{ type: 'text', text: 'echo: hello' }])
  })
})
