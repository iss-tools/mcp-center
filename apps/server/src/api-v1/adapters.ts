import type { CatalogTool } from '@iss-ai/mcp-center-shared'

export type FunctionToolsFormat = 'openai' | 'anthropic' | 'gemini'
export type ToolCallResponseFormat = 'mcp' | 'raw' | 'binary'

/** Sanitizes a tool name into a valid OpenAPI operationId. */
function toOperationId(endpointId: string, toolName: string): string {
  const raw = `${endpointId}_${toolName}`.replace(/[^a-zA-Z0-9_]/g, '_')
  return raw.replace(/_+/g, '_').replace(/^_|_$/g, '') || 'call_tool'
}

/** Ensures a tool schema is a valid JSON Schema object for OpenAPI / LLM exports. */
function normalizeSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} }
  }
  const obj = schema as Record<string, unknown>
  if (!obj.type) {
    return { type: 'object', ...obj }
  }
  return obj
}

/**
 * Dynamically generates an OpenAPI 3.1.0 specification exposing every tool
 * under an endpoint as a dedicated POST operation.
 *
 * Compatible with Dify, Coze, n8n, GPT Actions, Swagger UI, and Postman.
 */
export function buildEndpointOpenApiSpec(options: {
  endpoint: { id: string; name: string; description?: string }
  tools: CatalogTool[]
  version: string
  serverUrl: string
}): Record<string, unknown> {
  const { endpoint, tools, version, serverUrl } = options
  const paths: Record<string, unknown> = {}

  for (const tool of tools) {
    const encodedEndpoint = encodeURIComponent(endpoint.id)
    const encodedTool = encodeURIComponent(tool.qualified)
    const pathKey = `/api/v1/endpoints/${encodedEndpoint}/tools/${encodedTool}/call`
    const schema = normalizeSchema(tool.inputSchema)
    const summary = (tool.description ?? '').split(/\r?\n/)[0]?.slice(0, 120) || tool.qualified

    paths[pathKey] = {
      post: {
        operationId: toOperationId(endpoint.id, tool.qualified),
        tags: [tool.serverId || endpoint.id],
        summary,
        description: tool.description || undefined,
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'format',
            in: 'query',
            required: false,
            description:
              '响应格式：mcp（默认，保留原始 content 数组）、raw（直接解包 JSON/文本，推荐第三方平台使用）、binary（直接返回图片/PDF 二进制字节）。',
            schema: {
              type: 'string',
              enum: ['mcp', 'raw', 'binary'],
              default: 'mcp'
            }
          }
        ],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema
            },
            'multipart/form-data': {
              schema
            }
          }
        },
        responses: {
          '200': {
            description: '工具调用成功',
            content: {
              'application/json': {
                schema: { type: 'object', additionalProperties: true }
              },
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' }
              }
            }
          },
          '400': { $ref: '#/components/responses/ErrorResponse' },
          '401': { $ref: '#/components/responses/ErrorResponse' },
          '403': { $ref: '#/components/responses/ErrorResponse' },
          '404': { $ref: '#/components/responses/ErrorResponse' },
          '409': { $ref: '#/components/responses/ErrorResponse' }
        }
      }
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: `MCP Center · ${endpoint.name || endpoint.id}`,
      version,
      description:
        endpoint.description ||
        `由出口「${endpoint.id}」动态生成的工具级 OpenAPI 3.1 契约，共 ${tools.length} 个工具。支持 JSON 直传参数或 multipart/form-data 文件上传。`
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: '在控制台创建的 API Key（前缀 `mc_`），需具备 `invoke` 权限。'
        }
      },
      responses: {
        ErrorResponse: {
          description: '错误响应',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['ok', 'error'],
                properties: {
                  ok: { type: 'boolean', const: false },
                  error: {
                    type: 'object',
                    required: ['code', 'message'],
                    properties: {
                      code: { type: 'string' },
                      message: { type: 'string' }
                    }
                  }
                }
              }
            }
          }
        }
      }
    },
    paths
  }
}

/**
 * Exports endpoint tools as LLM Function Calling schemas.
 */
export function exportFunctionTools(tools: CatalogTool[], format: FunctionToolsFormat): unknown {
  if (format === 'anthropic') {
    return tools.map((tool) => ({
      name: tool.qualified,
      description: tool.description ?? '',
      input_schema: normalizeSchema(tool.inputSchema)
    }))
  }

  if (format === 'gemini') {
    return {
      functionDeclarations: tools.map((tool) => ({
        name: tool.qualified,
        description: tool.description ?? '',
        parameters: normalizeSchema(tool.inputSchema)
      }))
    }
  }

  // Default: OpenAI Chat Completions / Responses API format
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.qualified,
      description: tool.description ?? '',
      parameters: normalizeSchema(tool.inputSchema)
    }
  }))
}

interface ContentItem {
  type?: string
  text?: string
  data?: string
  mimeType?: string
  resource?: {
    uri?: string
    mimeType?: string
    text?: string
    blob?: string
  }
  [key: string]: unknown
}

function tryParseJsonText(text: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = text.trim()
  if (!trimmed) return { ok: false }
  const first = trimmed[0]
  if (
    first !== '{' &&
    first !== '[' &&
    first !== '"' &&
    first !== '-' &&
    !(first >= '0' && first <= '9') &&
    trimmed !== 'true' &&
    trimmed !== 'false' &&
    trimmed !== 'null'
  ) {
    return { ok: false }
  }
  try {
    return { ok: true, value: JSON.parse(trimmed) }
  } catch {
    return { ok: false }
  }
}

/**
 * Unwraps an MCP `CallToolResult` envelope into a direct REST payload for `?format=raw`.
 */
export function unwrapToolResult(result: Record<string, unknown>): unknown {
  const content = Array.isArray(result.content) ? (result.content as ContentItem[]) : null
  if (!content || content.length === 0) {
    return result
  }

  if (content.length === 1) {
    const item = content[0]
    if (item?.type === 'text' && typeof item.text === 'string') {
      const parsed = tryParseJsonText(item.text)
      return parsed.ok ? parsed.value : { text: item.text }
    }
    if (item?.type === 'image' && typeof item.data === 'string') {
      return {
        type: 'image',
        mimeType: item.mimeType || 'application/octet-stream',
        data: item.data
      }
    }
    if (item?.type === 'resource' && item.resource) {
      if (typeof item.resource.text === 'string') {
        const parsed = tryParseJsonText(item.resource.text)
        return parsed.ok ? parsed.value : { text: item.resource.text, uri: item.resource.uri }
      }
      if (typeof item.resource.blob === 'string') {
        return {
          type: 'resource',
          uri: item.resource.uri,
          mimeType: item.resource.mimeType || 'application/octet-stream',
          data: item.resource.blob
        }
      }
    }
    return item
  }

  return content.map((item) => {
    if (item?.type === 'text' && typeof item.text === 'string') {
      const parsed = tryParseJsonText(item.text)
      return parsed.ok ? parsed.value : { type: 'text', text: item.text }
    }
    return item
  })
}

/**
 * Extracts the first binary payload (image or resource blob) from an MCP `CallToolResult`
 * for `?format=binary` or binary `Accept` content negotiation.
 */
export function extractBinaryResult(result: Record<string, unknown>): { buffer: Buffer; mimeType: string } | null {
  const content = Array.isArray(result.content) ? (result.content as ContentItem[]) : null
  if (!content) return null

  for (const item of content) {
    if (item?.type === 'image' && typeof item.data === 'string') {
      return {
        buffer: Buffer.from(item.data, 'base64'),
        mimeType: item.mimeType || 'application/octet-stream'
      }
    }
    if (item?.type === 'resource' && item.resource && typeof item.resource.blob === 'string') {
      return {
        buffer: Buffer.from(item.resource.blob, 'base64'),
        mimeType: item.resource.mimeType || 'application/octet-stream'
      }
    }
  }
  return null
}

/**
 * Parses a `multipart/form-data` request body into tool arguments using Node's
 * built-in Web Fetch `Request.formData()`. Uploaded files are automatically
 * encoded as Base64 and paired with `mimeType` when not explicitly provided.
 */
export async function parseMultipartArgs(rawBody: Buffer, contentType: string): Promise<Record<string, unknown>> {
  const request = new Request('http://mcp-center.local/', {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: new Uint8Array(rawBody)
  })
  const formData = await request.formData()
  const args: Record<string, unknown> = {}

  for (const [key, value] of formData.entries()) {
    if (typeof value === 'string') {
      if (key === 'arguments') {
        const parsed = tryParseJsonText(value)
        if (parsed.ok && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value)) {
          Object.assign(args, parsed.value as Record<string, unknown>)
          continue
        }
      }
      const parsed = tryParseJsonText(value)
      args[key] = parsed.ok ? parsed.value : value
    } else {
      const arrayBuf = await value.arrayBuffer()
      args[key] = Buffer.from(arrayBuf).toString('base64')
      if (args.mimeType === undefined && value.type) {
        args.mimeType = value.type
      }
    }
  }
  return args
}
