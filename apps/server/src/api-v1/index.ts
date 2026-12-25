import type http from 'node:http'
import type { URL } from 'node:url'
import { TempFileSizeError, type CenterRuntime, type RuntimeEvent } from '@iss-ai/mcp-center-core'
import {
  effectiveEndpointAuth,
  principalAllowsEndpoint,
  principalHasScope,
  type ApiKeyScope,
  type AuthPrincipal
} from '@iss-ai/mcp-center-shared'
import { extractRequestToken, resolveRequestPrincipal } from '../auth.js'
import { clampLimit, decodePathParam, HttpError, readJsonBody } from '../console/body.js'
import type { McpOAuthServer } from '../oauth/server.js'
import {
  buildEndpointOpenApiSpec,
  exportFunctionTools,
  extractBinaryResult,
  parseMultipartArgs,
  unwrapToolResult,
  type FunctionToolsFormat,
  type ToolCallResponseFormat
} from './adapters.js'
import { buildOpenApiSpec } from './openapi.js'

const MAX_TOOL_CALL_BYTES = 30 * 1024 * 1024

export type ApiV1ErrorCode =
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'BAD_REQUEST'
  | 'PAYLOAD_TOO_LARGE'
  | 'CONFLICT'
  | 'ENDPOINT_DISABLED'
  | 'INTERNAL_ERROR'

export interface ApiV1Context {
  req: http.IncomingMessage
  res: http.ServerResponse
  url: URL
  runtime: CenterRuntime
  oauth?: McpOAuthServer
  cors: Record<string, string>
  send: (status: number, data: unknown) => void
}

function sendError(send: ApiV1Context['send'], status: number, code: ApiV1ErrorCode, message: string): void {
  send(status, { ok: false, error: { code, message } })
}

function requireAuth(ctx: ApiV1Context, anyOfScopes: ApiKeyScope[], allowQueryToken = false): AuthPrincipal | null {
  const token = extractRequestToken(ctx.req, ctx.url, allowQueryToken)
  if (!token) {
    sendError(ctx.send, 401, 'UNAUTHORIZED', '缺少 Authorization: Bearer <token> 或 X-API-Key 凭证')
    return null
  }
  const allowOAuth = effectiveEndpointAuth(ctx.runtime.config?.defaultExitAuth).allowOAuth !== false
  const principal = resolveRequestPrincipal(ctx.runtime, ctx.oauth, token, allowOAuth)
  if (!principal) {
    sendError(ctx.send, 401, 'UNAUTHORIZED', '凭证无效、已过期或已停用')
    return null
  }
  const permitted = anyOfScopes.some((scope) => principalHasScope(principal, scope))
  if (!permitted) {
    sendError(ctx.send, 403, 'FORBIDDEN', `当前凭证缺少所需权限（需要 ${anyOfScopes.join(' 或 ')}）`)
    return null
  }
  return principal
}

function ensureEndpointAccess(
  ctx: ApiV1Context,
  principal: AuthPrincipal,
  endpointId: string
): { endpoint: NonNullable<ReturnType<CenterRuntime['endpointById']>> } | null {
  if (!principalAllowsEndpoint(principal, endpointId)) {
    sendError(ctx.send, 403, 'FORBIDDEN', `当前凭证无权访问出口 ${endpointId}`)
    return null
  }
  const endpoint = ctx.runtime.endpointById(endpointId)
  if (!endpoint) {
    sendError(ctx.send, 404, 'NOT_FOUND', `出口 ${endpointId} 不存在`)
    return null
  }
  if (!endpoint.enabled) {
    sendError(ctx.send, 409, 'ENDPOINT_DISABLED', `出口 ${endpointId} 已停用`)
    return null
  }
  return { endpoint }
}

function asArguments(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function extractCallArguments(body: unknown): Record<string, unknown> | undefined {
  if (body === undefined || body === null) return {}
  if (typeof body !== 'object' || Array.isArray(body)) return undefined
  const obj = body as Record<string, unknown>
  const keys = Object.keys(obj)
  // Backwards-compatible `{ arguments: { ... } }` envelope when no sibling tool fields are present
  if (keys.length === 1 && keys[0] === 'arguments') {
    return asArguments(obj.arguments)
  }
  return obj
}

async function readRawBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
    bytes += buf.byteLength
    if (bytes > maxBytes) {
      const mb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10
      throw new HttpError(413, `请求体过大（上限 ${mb}MB）`)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function resolveResponseFormat(url: URL, acceptHeader: string | undefined): ToolCallResponseFormat {
  const query = url.searchParams.get('format')?.trim().toLowerCase()
  if (query === 'raw' || query === 'binary' || query === 'mcp') return query
  if (url.searchParams.get('unwrap') === '1' || url.searchParams.get('unwrap') === 'true') return 'raw'
  if (
    typeof acceptHeader === 'string' &&
    /^(image\/|application\/pdf|application\/octet-stream)/i.test(acceptHeader.trim())
  ) {
    return 'binary'
  }
  return 'mcp'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 面向外部集成的公共 REST + SSE 路由分发器（`/api/v1/*`）。
 *
 * 与控制台内部接口隔离：
 * - 不要求 `x-mcp-center: 1` 头，统一复用双凭证体系（API Key `mc_...` 与 OAuth 2.1 `mco_...`）；
 * - 支持 `Authorization: Bearer <token>` 与 `X-API-Key: <token>`；
 * - 所有错误返回统一结构 `{ ok: false, error: { code, message } }`；
 * - 完整复用源级开关、出口裁剪、权限策略与审计日志。
 */
export async function dispatchApiV1(ctx: ApiV1Context): Promise<void> {
  const { req, res, url, runtime, cors, send } = ctx
  const method = req.method ?? 'GET'
  const pathname = url.pathname

  try {
    // 1. 公开元信息接口（无需鉴权）
    if (method === 'GET' && pathname === '/api/v1/health') {
      send(200, { ok: true, apiVersion: 'v1', version: runtime.version })
      return
    }
    if (method === 'GET' && pathname === '/api/v1/openapi.json') {
      send(200, buildOpenApiSpec(runtime.version, `${url.protocol}//${url.host}`))
      return
    }

    // 2. 数据面：出口列表、工具清单与工具调用
    if (method === 'GET' && pathname === '/api/v1/endpoints') {
      const principal = requireAuth(ctx, ['invoke', 'read'])
      if (!principal) return
      const endpoints = runtime.endpointSummaries().filter((item) => principalAllowsEndpoint(principal, item.id))
      send(200, { ok: true, endpoints })
      return
    }

    const endpointToolsMatch = /^\/api\/v1\/endpoints\/([^/]+)\/tools$/.exec(pathname)
    if (method === 'GET' && endpointToolsMatch) {
      const principal = requireAuth(ctx, ['invoke', 'read'])
      if (!principal) return
      const endpointId = decodePathParam(endpointToolsMatch[1], '出口 ID')
      const access = ensureEndpointAccess(ctx, principal, endpointId)
      if (!access) return
      const { endpoint } = access
      send(200, {
        ok: true,
        endpoint: {
          id: endpoint.id,
          name: endpoint.name,
          kind: runtime.endpointKind(endpoint.id),
          naming: endpoint.naming
        },
        tools: runtime.gateway.listTools(runtime.viewFor(endpoint), principal)
      })
      return
    }

    const endpointOpenApiMatch = /^\/api\/v1\/endpoints\/([^/]+)\/openapi\.json$/.exec(pathname)
    if (method === 'GET' && endpointOpenApiMatch) {
      const principal = requireAuth(ctx, ['invoke', 'read'])
      if (!principal) return
      const endpointId = decodePathParam(endpointOpenApiMatch[1], '出口 ID')
      const access = ensureEndpointAccess(ctx, principal, endpointId)
      if (!access) return
      const { endpoint } = access
      const tools = runtime.gateway.listTools(runtime.viewFor(endpoint), principal)
      send(
        200,
        buildEndpointOpenApiSpec({
          endpoint: { id: endpoint.id, name: endpoint.name, description: endpoint.description },
          tools,
          version: runtime.version,
          serverUrl: `${url.protocol}//${url.host}`
        })
      )
      return
    }

    const endpointFunctionToolsMatch = /^\/api\/v1\/endpoints\/([^/]+)\/function-tools$/.exec(pathname)
    if (method === 'GET' && endpointFunctionToolsMatch) {
      const principal = requireAuth(ctx, ['invoke', 'read'])
      if (!principal) return
      const endpointId = decodePathParam(endpointFunctionToolsMatch[1], '出口 ID')
      const access = ensureEndpointAccess(ctx, principal, endpointId)
      if (!access) return
      const { endpoint } = access
      const rawFormat = (url.searchParams.get('format') ?? 'openai').trim().toLowerCase()
      const format: FunctionToolsFormat = rawFormat === 'anthropic' || rawFormat === 'gemini' ? rawFormat : 'openai'
      const tools = runtime.gateway.listTools(runtime.viewFor(endpoint), principal)
      send(200, {
        ok: true,
        endpoint: endpoint.id,
        format,
        tools: exportFunctionTools(tools, format)
      })
      return
    }

    const toolCallMatch = /^\/api\/v1\/endpoints\/([^/]+)\/tools\/([^/]+)\/call$/.exec(pathname)
    if (method === 'POST' && toolCallMatch) {
      const principal = requireAuth(ctx, ['invoke'])
      if (!principal) return
      const endpointId = decodePathParam(toolCallMatch[1], '出口 ID')
      const toolName = decodePathParam(toolCallMatch[2], '工具名')
      const access = ensureEndpointAccess(ctx, principal, endpointId)
      if (!access) return
      const { endpoint } = access
      const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : ''
      let args: Record<string, unknown> | undefined
      if (/^multipart\/form-data/i.test(contentType)) {
        const rawBody = await readRawBody(req, MAX_TOOL_CALL_BYTES)
        args = await parseMultipartArgs(rawBody, contentType)
      } else {
        const body = await readJsonBody<unknown>(req, MAX_TOOL_CALL_BYTES)
        args = extractCallArguments(body)
      }
      if (!args) {
        sendError(send, 400, 'BAD_REQUEST', 'arguments 必须是 JSON 对象')
        return
      }
      const format = resolveResponseFormat(url, req.headers.accept)
      const started = Date.now()
      const result = await runtime.gateway.callTool(toolName, args, runtime.viewFor(endpoint), { principal })
      const durationMs = Date.now() - started

      if (format === 'binary' && !result.isError) {
        const binary = extractBinaryResult(result as Record<string, unknown>)
        if (binary) {
          res.writeHead(200, {
            'content-type': binary.mimeType,
            'content-length': String(binary.buffer.byteLength),
            'x-mcp-duration-ms': String(durationMs),
            ...cors
          })
          res.end(binary.buffer)
          return
        }
      }

      if (format === 'raw') {
        const payload = unwrapToolResult(result as Record<string, unknown>)
        if (result.isError) {
          send(502, { ok: false, error: { code: 'INTERNAL_ERROR', message: '工具返回错误' }, result: payload })
          return
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'x-mcp-duration-ms': String(durationMs),
          ...cors
        })
        res.end(JSON.stringify(payload))
        return
      }

      send(200, {
        ok: !result.isError,
        endpoint: endpointId,
        tool: toolName,
        durationMs,
        result
      })
      return
    }

    // 3. 控制面：出口增删改
    if (method === 'POST' && pathname === '/api/v1/endpoints') {
      if (!requireAuth(ctx, ['admin'])) return
      const body = await readJsonBody<Record<string, unknown>>(req)
      try {
        const endpoint = runtime.addEndpoint(body)
        send(201, { ok: true, endpoint })
      } catch (error) {
        sendError(send, 400, 'BAD_REQUEST', messageOf(error))
      }
      return
    }

    const endpointItemMatch = /^\/api\/v1\/endpoints\/([^/]+)$/.exec(pathname)
    if (endpointItemMatch && (method === 'PUT' || method === 'DELETE')) {
      if (!requireAuth(ctx, ['admin'])) return
      const id = decodePathParam(endpointItemMatch[1], '出口 ID')
      try {
        if (method === 'PUT') {
          const body = await readJsonBody<Record<string, unknown>>(req)
          const endpoint = runtime.updateEndpoint(id, body)
          send(200, { ok: true, endpoint })
        } else {
          const endpoint = runtime.removeEndpoint(id)
          send(200, { ok: true, endpoint })
        }
      } catch (error) {
        sendError(send, 400, 'BAD_REQUEST', messageOf(error))
      }
      return
    }

    // 4. 控制面：MCP 服务查询与管理
    if (method === 'GET' && pathname === '/api/v1/servers') {
      const principal = requireAuth(ctx, ['read'])
      if (!principal) return
      const states = new Map(runtime.discovery.states().map((state) => [state.id, state]))
      const catalog = runtime.gateway.listTools(undefined, principal)
      send(200, {
        ok: true,
        servers: runtime.registry.list().map((entry) => {
          const tools = catalog.filter((tool) => tool.serverId === entry.id)
          return {
            ...entry,
            state: states.get(entry.id) ?? { id: entry.id, status: 'idle', toolCount: 0 },
            toolNames: tools.map((tool) => tool.tool)
          }
        })
      })
      return
    }

    if (method === 'POST' && pathname === '/api/v1/servers') {
      if (!requireAuth(ctx, ['admin'])) return
      const body = await readJsonBody<Record<string, unknown>>(req)
      try {
        const server = runtime.addServer(body)
        send(201, { ok: true, server })
      } catch (error) {
        sendError(send, 400, 'BAD_REQUEST', messageOf(error))
      }
      return
    }

    const serverRefreshMatch = /^\/api\/v1\/servers\/([^/]+)\/refresh$/.exec(pathname)
    if (method === 'POST' && serverRefreshMatch) {
      if (!requireAuth(ctx, ['admin'])) return
      const id = decodePathParam(serverRefreshMatch[1], 'MCP ID')
      try {
        await runtime.refreshServer(id)
        const state = runtime.discovery.states().find((item) => item.id === id)
        send(200, { ok: true, state })
      } catch (error) {
        sendError(send, 400, 'BAD_REQUEST', messageOf(error))
      }
      return
    }

    const serverItemMatch = /^\/api\/v1\/servers\/([^/]+)$/.exec(pathname)
    if (serverItemMatch && (method === 'PUT' || method === 'DELETE')) {
      if (!requireAuth(ctx, ['admin'])) return
      const id = decodePathParam(serverItemMatch[1], 'MCP ID')
      try {
        if (method === 'PUT') {
          const body = await readJsonBody<Record<string, unknown>>(req)
          const server = runtime.updateServer(id, body)
          send(200, { ok: true, server })
        } else {
          const server = runtime.removeServer(id)
          send(200, { ok: true, server })
        }
      } catch (error) {
        sendError(
          send,
          method === 'DELETE' ? 404 : 400,
          method === 'DELETE' ? 'NOT_FOUND' : 'BAD_REQUEST',
          messageOf(error)
        )
      }
      return
    }

    // 5. 审批与审计日志
    if (method === 'GET' && pathname === '/api/v1/approvals') {
      if (!requireAuth(ctx, ['read'])) return
      send(200, {
        ok: true,
        pending: runtime.approvals.pendingList(),
        history: runtime.approvals.historyList(30)
      })
      return
    }

    const approvalResolveMatch = /^\/api\/v1\/approvals\/([^/]+)\/resolve$/.exec(pathname)
    if (method === 'POST' && approvalResolveMatch) {
      if (!requireAuth(ctx, ['admin'])) return
      const id = decodePathParam(approvalResolveMatch[1], '审批 ID')
      const body = await readJsonBody<{ decision?: string }>(req)
      const decision = body?.decision === 'allow' ? true : body?.decision === 'deny' ? false : null
      if (decision === null) {
        sendError(send, 400, 'BAD_REQUEST', 'decision 必须是 allow 或 deny')
        return
      }
      const approval = runtime.approvals.resolve(id, decision)
      if (!approval) {
        sendError(send, 404, 'NOT_FOUND', '审批请求不存在或已处理')
        return
      }
      send(200, { ok: true, approval })
      return
    }

    if (method === 'GET' && pathname === '/api/v1/logs') {
      if (!requireAuth(ctx, ['read'])) return
      const limit = clampLimit(url.searchParams.get('limit'), 100, 1, 2000)
      send(200, { ok: true, logs: runtime.logger.recent(limit) })
      return
    }

    // 6. SSE 实时事件流
    if (method === 'GET' && pathname === '/api/v1/events') {
      if (!requireAuth(ctx, ['read'], true)) return
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        ...cors
      })
      const writeEvent = (event: string, data: unknown) => {
        if (res.writableEnded) return
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }
      writeEvent('ready', {
        version: runtime.version,
        pendingApprovals: runtime.approvals.count(),
        toolCount: runtime.toolNames().length
      })
      const unsubscribe = runtime.onEvent((evt: RuntimeEvent) => {
        if (evt.type === 'config') return // 避免通过外部事件流泄露内部配置与密钥
        writeEvent(evt.type, 'data' in evt ? evt.data : {})
      })
      const ping = setInterval(() => {
        if (!res.writableEnded) res.write(': ping\n\n')
      }, 25_000)
      ping.unref?.()
      req.on('close', () => {
        clearInterval(ping)
        unsubscribe()
      })
      return
    }

    // 7. 受控临时文件上传与元数据查询
    if (method === 'POST' && pathname === '/api/v1/files') {
      const principal = requireAuth(ctx, ['invoke', 'admin'])
      if (!principal) return
      if (!runtime.tempFiles.enabled) {
        sendError(send, 409, 'CONFLICT', '临时文件存储未启用')
        return
      }
      const maxUploadBytes = runtime.tempFiles.config.maxUploadBytes
      const contentType = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : ''
      try {
        let data: Buffer
        let filename: string | undefined
        let mimeType: string | undefined
        if (/application\/json/i.test(contentType)) {
          const jsonLimit = Math.ceil(maxUploadBytes * 1.4) + 64 * 1024
          const body = await readJsonBody<{
            filename?: unknown
            mimeType?: unknown
            base64?: unknown
            dataUri?: unknown
          }>(req, jsonLimit)
          filename = typeof body.filename === 'string' ? body.filename.trim() : undefined
          mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : undefined
          if (typeof body.dataUri === 'string' && body.dataUri.startsWith('data:')) {
            const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(body.dataUri)
            if (!match) {
              sendError(send, 400, 'BAD_REQUEST', 'dataUri 格式无效')
              return
            }
            if (!mimeType && match[1]) mimeType = match[1].trim()
            if (match[2]) {
              data = Buffer.from(match[3], 'base64')
            } else {
              try {
                data = Buffer.from(decodeURIComponent(match[3]), 'utf8')
              } catch {
                sendError(send, 400, 'BAD_REQUEST', 'dataUri 文本编码无效')
                return
              }
            }
          } else if (typeof body.base64 === 'string' && body.base64.trim()) {
            data = Buffer.from(body.base64.trim(), 'base64')
          } else {
            sendError(send, 400, 'BAD_REQUEST', '请提供 base64 或 dataUri 字段')
            return
          }
        } else {
          data = await readRawBody(req, maxUploadBytes)
          const rawHeaderName = req.headers['x-file-name']
          if (typeof rawHeaderName === 'string' && rawHeaderName.trim()) {
            try {
              filename = decodeURIComponent(rawHeaderName.trim())
            } catch {
              filename = rawHeaderName.trim()
            }
          } else {
            const qName = url.searchParams.get('filename')
            if (qName?.trim()) filename = qName.trim()
          }
          if (contentType && !/^application\/octet-stream/i.test(contentType)) {
            mimeType = contentType.split(';')[0].trim()
          }
        }
        const saved = runtime.tempFiles.saveUpload({
          data,
          filename,
          mimeType,
          source: 'api-v1'
        })
        send(201, { ok: true, ...saved })
      } catch (error) {
        if (error instanceof TempFileSizeError) {
          sendError(send, 413, 'PAYLOAD_TOO_LARGE', error.message)
          return
        }
        throw error
      }
      return
    }

    const fileMetaMatch = /^\/api\/v1\/files\/([a-f0-9]{16,32})$/.exec(pathname)
    if (method === 'GET' && fileMetaMatch) {
      if (!requireAuth(ctx, ['read', 'invoke'])) return
      const fileId = fileMetaMatch[1]
      const entry = runtime.tempFiles.getEntry(fileId)
      if (!entry) {
        sendError(send, 404, 'NOT_FOUND', '文件不存在或已过期')
        return
      }
      send(200, {
        ok: true,
        fileId: entry.id,
        bucket: entry.bucket,
        originalName: entry.originalName,
        mimeType: entry.mimeType,
        size: entry.size,
        downloadUrl: runtime.tempFiles.buildDownloadUrl(entry),
        createdAt: entry.createdAt,
        expiresAt: entry.expiresAt
      })
      return
    }

    sendError(send, 404, 'NOT_FOUND', '接口不存在')
  } catch (error) {
    if (error instanceof HttpError) {
      const code: ApiV1ErrorCode =
        error.status === 404
          ? 'NOT_FOUND'
          : error.status === 413
            ? 'PAYLOAD_TOO_LARGE'
            : error.status === 409
              ? 'CONFLICT'
              : 'BAD_REQUEST'
      sendError(send, error.status, code, error.message)
      return
    }
    sendError(send, 500, 'INTERNAL_ERROR', messageOf(error))
  }
}
