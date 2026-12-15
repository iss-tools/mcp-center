# `@iss-ai/mcp-center-sdk`

Full-capability extension and programmatic facade SDK for MCP Center. Sits at the outermost extension layer so host applications can embed, extend, and operate MCP Center without wiring internal packages manually.

## Embedded Extension Facade

```ts
import { createMcpCenter, defineMcpPackage, definePlugin, defineTool } from '@iss-ai/mcp-center-sdk'

const customMcp = defineMcpPackage({
  id: 'custom',
  name: 'Custom Tools',
  description: 'Domain-specific host tools',
  tools: [
    defineTool({
      name: 'hello',
      description: 'Greet a caller',
      shape: {},
      operation: 'read',
      execute: async () => ({
        content: [{ type: 'text', text: 'hello from host extension' }]
      })
    })
  ]
})

const auditPlugin = definePlugin({
  name: 'host-guard',
  version: '1.0.0',
  description: 'Host custom guard plugin',
  intercept: async () => ({ decision: 'allow', reason: 'host-allowed' })
})

const center = await createMcpCenter({
  workspace: process.cwd(),
  control: false,
  stdio: false,
  relay: false,
  writeRuntimeInfo: false,
  silent: true
})
  .useMemoryStores()
  .useMcp(customMcp)
  .usePlugin(auditPlugin)
  .start()

const result = await center.tools.call({
  server: 'custom',
  tool: 'hello'
})

await center.close()
```

## Remote Client Subpath (`@iss-ai/mcp-center-sdk/client`)

For browser or remote Node.js callers that communicate over HTTP/WebSocket without embedding the server:

```ts
import { createMcpCenterClient } from '@iss-ai/mcp-center-sdk/client'

const client = createMcpCenterClient({
  baseUrl: '/mcp-proxy',
  getHeaders: () => ({ Authorization: 'Bearer <token>' }),
  apiKey: '<open-api-key>'
})

const { servers } = await client.servers.list()
```
