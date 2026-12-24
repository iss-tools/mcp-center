import { describe, expect, it } from 'vitest'
import type { CatalogTool } from '@iss-ai/mcp-center-shared'
import {
  buildEndpointOpenApiSpec,
  exportFunctionTools,
  extractBinaryResult,
  parseMultipartArgs,
  unwrapToolResult
} from '../src/api-v1/adapters.js'

const sampleTools: CatalogTool[] = [
  {
    qualified: 'macos__macos_ocr_image',
    serverId: 'macos',
    serverName: 'macOS Tools',
    tool: 'macos_ocr_image',
    description: 'OCR text from an image\nSupports multiple languages',
    inputSchema: {
      type: 'object',
      properties: {
        base64: { type: 'string' },
        mimeType: { type: 'string' },
        languages: { type: 'array', items: { type: 'string' } }
      }
    }
  }
]

describe('api-v1 adapters', () => {
  it('builds a dynamic OpenAPI 3.1.0 spec for an endpoint', () => {
    const spec = buildEndpointOpenApiSpec({
      endpoint: { id: 'macos', name: 'macOS Tools' },
      tools: sampleTools,
      version: '0.2.2',
      serverUrl: 'http://127.0.0.1:8899'
    }) as any

    expect(spec.openapi).toBe('3.1.0')
    expect(spec.servers[0].url).toBe('http://127.0.0.1:8899')
    const op = spec.paths['/api/v1/endpoints/macos/tools/macos__macos_ocr_image/call'].post
    expect(op.operationId).toBe('macos_macos_macos_ocr_image')
    expect(op.summary).toBe('OCR text from an image')
    expect(op.requestBody.content['application/json'].schema).toEqual(sampleTools[0].inputSchema)
    expect(op.requestBody.content['multipart/form-data'].schema).toEqual(sampleTools[0].inputSchema)
  })

  it('exports Function Calling schemas for OpenAI, Anthropic, and Gemini', () => {
    const openai = exportFunctionTools(sampleTools, 'openai') as any[]
    expect(openai[0]).toMatchObject({
      type: 'function',
      function: { name: 'macos__macos_ocr_image', parameters: sampleTools[0].inputSchema }
    })

    const anthropic = exportFunctionTools(sampleTools, 'anthropic') as any[]
    expect(anthropic[0]).toMatchObject({
      name: 'macos__macos_ocr_image',
      input_schema: sampleTools[0].inputSchema
    })

    const gemini = exportFunctionTools(sampleTools, 'gemini') as any
    expect(gemini.functionDeclarations[0]).toMatchObject({
      name: 'macos__macos_ocr_image',
      parameters: sampleTools[0].inputSchema
    })
  })

  it('unwraps MCP content results for raw and binary formats', () => {
    expect(unwrapToolResult({ content: [{ type: 'text', text: '{"ok":true,"count":3}' }] })).toEqual({
      ok: true,
      count: 3
    })
    expect(unwrapToolResult({ content: [{ type: 'text', text: 'hello world' }] })).toEqual({
      text: 'hello world'
    })

    const pngBytes = Buffer.from([137, 80, 78, 71])
    const b64 = pngBytes.toString('base64')
    const binary = extractBinaryResult({
      content: [{ type: 'image', mimeType: 'image/png', data: b64 }]
    })
    expect(binary?.mimeType).toBe('image/png')
    expect(binary?.buffer.equals(pngBytes)).toBe(true)
    expect(extractBinaryResult({ content: [{ type: 'text', text: 'no binary' }] })).toBeNull()
  })

  it('parses multipart/form-data file uploads into base64 arguments', async () => {
    const form = new FormData()
    const payload = Buffer.from('fake-png-data')
    form.append('base64', new Blob([payload], { type: 'image/png' }), 'test.png')
    form.append('languages', JSON.stringify(['zh-Hans', 'en-US']))

    const req = new Request('http://local/', { method: 'POST', body: form })
    const rawBody = Buffer.from(await req.arrayBuffer())
    const contentType = req.headers.get('content-type')!

    const args = await parseMultipartArgs(rawBody, contentType)
    expect(args.base64).toBe(payload.toString('base64'))
    expect(args.mimeType).toBe('image/png')
    expect(args.languages).toEqual(['zh-Hans', 'en-US'])
  })
})
