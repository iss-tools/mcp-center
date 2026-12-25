import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { getSharedTranslator } from '../../translate.js'
import { readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

const MAX_TRANSLATE_ITEMS = 200
const MAX_TRANSLATE_TEXT_LEN = 4_000

const MEDIA_MIME_BY_EXT: Record<string, string> = {
  // Audio
  '.mp3': 'audio/mpeg',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  // Image
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  // Document & Subtitle
  '.pdf': 'application/pdf',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8'
}

function isInsideDir(target: string, dir: string): boolean {
  const rel = path.relative(dir, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

async function resolveAllowedMediaFile(
  rawPath: string,
  workspace: string
): Promise<{ filePath: string; mimeType: string } | { error: string; status: number }> {
  let realTarget: string
  try {
    realTarget = await fs.realpath(rawPath)
  } catch {
    return { status: 404, error: '文件不存在' }
  }

  const ext = path.extname(realTarget).toLowerCase()
  const mimeType = MEDIA_MIME_BY_EXT[ext]
  if (!mimeType) {
    return { status: 403, error: '仅允许预览受支持的媒体或文档格式' }
  }

  const stat = await fs.stat(realTarget).catch(() => null)
  if (!stat || !stat.isFile()) {
    return { status: 404, error: '文件不存在' }
  }

  const allowedRoots: string[] = []
  for (const root of [workspace, os.tmpdir()]) {
    if (!root) continue
    try {
      allowedRoots.push(await fs.realpath(root))
    } catch {
      allowedRoots.push(path.resolve(root))
    }
  }

  if (!allowedRoots.some((root) => isInsideDir(realTarget, root))) {
    return { status: 403, error: '只允许预览当前工作区或系统临时目录内的媒体或文档文件' }
  }

  return { filePath: realTarget, mimeType }
}

function asArguments(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/**
 * 工具调试接口。
 *
 * 两个入口，对应两种视角：
 *
 * - 不带 `endpoint`：按源直调。可以调「没暴露」的工具（`debug`），因为控制台
 *   本来就在本机、等价于操作者本人；刚注册还没打开的 MCP 也需要能验证。
 * - 带 `endpoint`：按出口视图调，和真实客户端走同一套校验（可见性、前缀、
 *   出口过滤），用来复现「客户端为什么看不到 / 调不到这个工具」。
 *
 * 这也顺带成了「用 HTTP 调工具」的正式接口：把同一个 body POST 到这里即可，
 * 不需要先建立 MCP 会话。
 */
export function registerToolRoutes(router: ApiRouter): void {
  router.add('GET', '/api/tools', ({ runtime, url, send }) => {
    const endpointId = (url.searchParams.get('endpoint') ?? '').trim()
    if (!endpointId) {
      send(200, { endpoint: null, tools: runtime.gateway.listTools() })
      return
    }

    const endpoint = runtime.endpointById(endpointId)
    if (!endpoint) {
      send(404, { error: `出口 ${endpointId} 不存在` })
      return
    }
    if (!endpoint.enabled) {
      send(409, { error: `出口 ${endpointId} 已停用` })
      return
    }
    send(200, {
      endpoint: {
        id: endpoint.id,
        name: endpoint.name,
        kind: runtime.endpointKind(endpoint.id),
        naming: endpoint.naming
      },
      tools: runtime.gateway.listTools(runtime.viewFor(endpoint))
    })
  })

  router.add('POST', '/api/tools/translate', async ({ req, send }) => {
    const body = await readJsonBody<{ targetLang?: unknown; texts?: unknown }>(req)
    const targetLang = typeof body.targetLang === 'string' ? body.targetLang.trim() : ''
    if (!targetLang || targetLang.length > 16) {
      send(400, { error: 'targetLang 必填且长度不超过 16' })
      return
    }
    if (!Array.isArray(body.texts)) {
      send(400, { error: 'texts 必须是字符串数组' })
      return
    }
    if (body.texts.length > MAX_TRANSLATE_ITEMS) {
      send(400, { error: `单次最多翻译 ${MAX_TRANSLATE_ITEMS} 条文本` })
      return
    }
    const texts = body.texts.map((item) => (typeof item === 'string' ? item.slice(0, MAX_TRANSLATE_TEXT_LEN) : ''))
    const result = await getSharedTranslator().translate(targetLang, texts)
    send(200, result)
  })

  router.add('POST', '/api/tools/call', async ({ req, runtime, send }) => {
    const body = await readJsonBody<{ endpoint?: string; server?: string; tool?: string; arguments?: unknown }>(
      req,
      30 * 1024 * 1024
    )
    const tool = (body.tool ?? '').trim()
    if (!tool) {
      send(400, { error: 'tool 必填：工具名（出口视角下是客户端看到的名字）' })
      return
    }
    const args = asArguments(body.arguments)
    if (!args) {
      send(400, { error: 'arguments 需要是 JSON 对象' })
      return
    }

    const endpointId = (body.endpoint ?? '').trim()
    const serverId = (body.server ?? '').trim()
    const started = Date.now()

    if (endpointId) {
      const endpoint = runtime.endpointById(endpointId)
      if (!endpoint) {
        send(404, { error: `出口 ${endpointId} 不存在` })
        return
      }
      const result = await runtime.gateway.callTool(tool, args, runtime.viewFor(endpoint))
      send(200, {
        ok: !result.isError,
        target: { endpoint: endpointId, tool },
        durationMs: Date.now() - started,
        result
      })
      return
    }

    if (!serverId) {
      send(400, { error: 'server 或 endpoint 至少要给一个' })
      return
    }
    if (!runtime.registry.get(serverId)) {
      send(404, { error: `MCP ${serverId} 不存在` })
      return
    }

    const qualified = `${serverId}__${tool}`
    const result = await runtime.gateway.callTool(qualified, args, undefined, { debug: true })
    send(200, {
      ok: !result.isError,
      target: { server: serverId, tool, qualified },
      durationMs: Date.now() - started,
      result
    })
  })

  router.add('GET', '/api/tools/media', async ({ req, res, url, runtime, send }) => {
    const rawPath = (url.searchParams.get('path') ?? '').trim()
    if (!rawPath) {
      send(400, { error: 'path 必填' })
      return
    }
    const resolved = await resolveAllowedMediaFile(rawPath, runtime.config.workspace)
    if ('error' in resolved) {
      send(resolved.status, { error: resolved.error })
      return
    }

    const { filePath, mimeType } = resolved
    const stat = await fs.stat(filePath)
    const totalSize = stat.size
    const download = url.searchParams.get('download') === '1'
    const fileName = path.basename(filePath).replace(/[\r\n"\\]/g, '_')
    const asciiName = fileName.replace(/[^\x20-\x7e]/g, '_')
    const baseHeaders: Record<string, string | number> = {
      'content-type': mimeType,
      'x-content-type-options': 'nosniff',
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      ...(mimeType === 'image/svg+xml' ? { 'content-security-policy': "default-src 'none'; sandbox" } : {}),
      ...(download
        ? {
            'content-disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
          }
        : {})
    }

    const streamFile = (opts?: { start?: number; end?: number }) => {
      const stream = createReadStream(filePath, opts)
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500)
        res.end()
      })
      res.on('close', () => stream.destroy())
      stream.pipe(res)
    }

    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : ''
    const rangeMatch = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
    if (rangeMatch && (rangeMatch[1] || rangeMatch[2]) && totalSize > 0) {
      const isSuffix = !rangeMatch[1] && Boolean(rangeMatch[2])
      const start = isSuffix ? Math.max(0, totalSize - Number(rangeMatch[2])) : Number(rangeMatch[1])
      const end = isSuffix
        ? totalSize - 1
        : rangeMatch[2]
          ? Math.min(totalSize - 1, Number(rangeMatch[2]))
          : totalSize - 1
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
        res.writeHead(416, { 'content-range': `bytes */${totalSize}` })
        res.end()
        return
      }
      res.writeHead(206, {
        ...baseHeaders,
        'content-range': `bytes ${start}-${end}/${totalSize}`,
        'content-length': end - start + 1
      })
      streamFile({ start, end })
      return
    }

    res.writeHead(200, {
      ...baseHeaders,
      'content-length': totalSize
    })
    streamFile()
  })
}
