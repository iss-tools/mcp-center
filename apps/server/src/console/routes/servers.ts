import { decodePathParam, readJsonBody } from '../body.js'
import type { ApiRouter } from '../router.js'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * MCP 列表接口。
 *
 * 注册是中心的核心写操作：新增 / 修改 / 删除都会立即持久化并触发发现，
 * 控制台只通过这几个接口改列表，不直接改配置文件。
 *
 * 每条 MCP 自带一个出口（`/mcp/<id>`），这里一并算好地址与工具数，
 * 让控制台列表能直接复制地址，不用再猜路径。
 */
export function registerServerRoutes(router: ApiRouter): void {
  router.add('GET', '/api/servers', ({ runtime, send }) => {
    const states = new Map(runtime.discovery.states().map((state) => [state.id, state]))
    const catalog = runtime.gateway.listTools()
    const guards = runtime.guardFields()
    send(200, {
      servers: runtime.registry.list().map((entry) => {
        const tools = catalog.filter((tool) => tool.serverId === entry.id)
        return {
          ...entry,
          state: states.get(entry.id) ?? { id: entry.id, status: 'idle', toolCount: 0 },
          endpoint: {
            path: `/mcp/${entry.id}`,
            enabled: entry.enabled && entry.expose,
            toolCount: tools.length
          },
          toolNames: tools.map((tool) => tool.tool),
          /**
           * 详情页要的是「这个 MCP 报了什么」，而不是「当前暴露了什么」，
           * 所以停用 / 关闭暴露时明细仍然可看。挂在 capabilities 下而不是平铺，
           * 避免与注册项自己的 `tools`（暴露过滤）撞名。
           */
          capabilities: {
            tools: runtime.discovery.toolsOf(entry.id).map((tool) => ({
              name: tool.name,
              description: tool.description ?? '',
              inputSchema: tool.inputSchema,
              ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {})
            })),
            resources: runtime.discovery.resourcesOf(entry.id),
            prompts: runtime.discovery.promptsOf(entry.id),
            /**
             * 策略面板按它裁剪规则表单：只有能上报的字段才出现输入框，
             * 避免给外部 MCP 或 files 配一个永远命不中的「命令正则」。
             */
            guard: entry.transport === 'builtin' ? (guards[entry.id] ?? []) : []
          }
        }
      }),
      tools: catalog
    })
  })

  router.add('POST', '/api/servers', async ({ req, runtime, send }) => {
    const body = await readJsonBody<Record<string, unknown>>(req)
    try {
      const entry = runtime.addServer(body)
      send(201, { ok: true, server: entry })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  /** 批量注册：控制台粘贴一份 mcpServers 配置走这里，整批成功或整批失败。 */
  router.add('POST', '/api/servers/import', async ({ req, runtime, send }) => {
    const body = await readJsonBody<{ servers?: unknown }>(req)
    const list = Array.isArray(body?.servers) ? body.servers : []
    if (list.length === 0) {
      send(400, { error: 'servers 需要是非空数组，每项是一条标准 MCP 配置' })
      return
    }
    try {
      const entries = runtime.addServers(list)
      send(201, { ok: true, servers: entries })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  router.add('PUT', /^\/api\/servers\/([^/]+)$/, async ({ req, runtime, send }, match) => {
    const id = decodePathParam(match?.[1], 'MCP ID')
    const body = await readJsonBody<Record<string, unknown>>(req)
    try {
      const entry = runtime.updateServer(id, body)
      send(200, { ok: true, server: entry })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  router.add('DELETE', /^\/api\/servers\/([^/]+)$/, ({ runtime, send }, match) => {
    const id = decodePathParam(match?.[1], 'MCP ID')
    try {
      const entry = runtime.removeServer(id)
      send(200, { ok: true, server: entry })
    } catch (error) {
      send(404, { error: messageOf(error) })
    }
  })

  router.add('POST', /^\/api\/servers\/([^/]+)\/refresh$/, async ({ runtime, send }, match) => {
    const id = decodePathParam(match?.[1], 'MCP ID')
    try {
      await runtime.refreshServer(id)
      const state = runtime.discovery.states().find((item) => item.id === id)
      send(200, { ok: true, state })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  router.add('POST', /^\/api\/servers\/([^/]+)\/oauth\/start$/, async ({ runtime, send }, match) => {
    const id = decodePathParam(match?.[1], 'MCP ID')
    try {
      const result = await runtime.startServerOAuth(id)
      send(200, { ok: true, ...result })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  router.add('POST', /^\/api\/servers\/([^/]+)\/oauth\/revoke$/, async ({ runtime, send }, match) => {
    const id = decodePathParam(match?.[1], 'MCP ID')
    try {
      await runtime.revokeServerOAuth(id)
      send(200, { ok: true })
    } catch (error) {
      send(400, { error: messageOf(error) })
    }
  })

  router.add('GET', '/api/catalog', ({ runtime, send }) => {
    send(200, { tools: runtime.gateway.listTools() })
  })
}
