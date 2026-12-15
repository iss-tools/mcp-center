import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { isInside } from '@iss-ai/mcp-center-shared/node'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
}

let cachedUiDist: string | null = null

export function uiDistDir(): string | null {
  if (cachedUiDist && fs.existsSync(path.join(cachedUiDist, 'index.html'))) {
    return cachedUiDist
  }
  const candidates = [
    process.env.MCP_CENTER_UI_DIST,
    // 发布包自带的静态资源：@iss-ai/mcp-center/dist/console/static.js -> @iss-ai/mcp-center/public
    path.resolve(import.meta.dirname, '../../public'),
    // apps/server/dist/console/static.js -> apps/web/dist
    path.resolve(import.meta.dirname, '../../../web/dist'),
    // 从仓库根目录用 tsx 直接跑源码时（apps/server/src/console）
    path.resolve(process.cwd(), 'apps/web/dist')
  ].filter((item): item is string => Boolean(item))
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      cachedUiDist = candidate
      return candidate
    }
  }
  cachedUiDist = null
  return null
}

export async function serveStatic(pathname: string, res: http.ServerResponse): Promise<void> {
  const dist = uiDistDir()
  if (!dist) {
    res.writeHead(503, { 'content-type': 'text/html; charset=utf-8' })
    res.end(
      '<!doctype html><meta charset="utf-8"><title>MCP Center</title><body style="font-family:system-ui;padding:40px"><h1>控制台尚未构建</h1><p>请先在仓库根目录执行 <code>pnpm --filter @iss-ai/mcp-center-web build</code>（或 <code>npm run build</code>），然后刷新此页面。</p></body>'
    )
    return
  }

  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  const candidate = path.resolve(dist, relative)
  const fallback = path.join(dist, 'index.html')
  // isInside 比 startsWith 更严格：同前缀的兄弟目录（dist-old）不算命中。
  let file = fallback
  if (isInside(dist, candidate)) {
    try {
      const stat = await fs.promises.stat(candidate)
      if (stat.isFile()) file = candidate
    } catch {
      // 回落到 SPA index.html
    }
  }

  const ext = path.extname(file)
  const headers = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=3600'
  }
  if (res.req?.method === 'HEAD') {
    try {
      await fs.promises.stat(file)
      res.writeHead(200, headers)
      res.end()
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Not Found')
    }
    return
  }

  const stream = fs.createReadStream(file)
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy()
  })
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (!res.headersSent) {
      const status = error.code === 'ENOENT' ? 404 : 500
      res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(status === 404 ? 'Not Found' : 'Internal Server Error')
    } else if (!res.writableEnded) {
      res.destroy()
    }
  })
  stream.once('open', () => {
    if (res.writableEnded || res.destroyed) {
      stream.destroy()
      return
    }
    res.writeHead(200, headers)
    stream.pipe(res)
  })
}
