import type http from 'node:http'
import type { URL } from 'node:url'
import type { IngressManager } from '../ingress/index.js'
import type { LocalRelaySupervisor } from '../ingress/local-relay.js'
import type { CenterRuntime } from '@iss-ai/mcp-center-core'
import type { McpOAuthServer } from '../oauth/server.js'
import type { RelayClient } from '../transports/relay-client.js'

export interface ControlDeps {
  ingress: IngressManager
  localRelay: LocalRelaySupervisor
}

export interface ApiContext {
  req: http.IncomingMessage
  res: http.ServerResponse
  url: URL
  runtime: CenterRuntime
  relay: RelayClient
  deps: ControlDeps
  oauth?: McpOAuthServer
  send: (status: number, data: unknown) => void
}

export type RouteMatch = RegExpMatchArray | string[]

export type ApiHandler = (context: ApiContext, match: RouteMatch | null) => Promise<void> | void

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE'

interface Route {
  method: Method
  /** 字符串按完整路径匹配；正则用于带参数的路径。 */
  pattern: string | RegExp
  handler: ApiHandler
}

/** 极简路由表：先按方法过滤，再匹配路径，命中即停止。 */
export class ApiRouter {
  private readonly routes: Route[] = []

  add(method: Method, pattern: string | RegExp, handler: ApiHandler): void {
    this.routes.push({ method, pattern, handler })
  }

  async dispatch(context: ApiContext): Promise<boolean> {
    for (const route of this.routes) {
      if (route.method !== context.req.method) continue
      const match =
        typeof route.pattern === 'string'
          ? context.url.pathname === route.pattern
            ? []
            : null
          : context.url.pathname.match(route.pattern)
      if (!match) continue
      await route.handler(context, match)
      return true
    }
    return false
  }
}
