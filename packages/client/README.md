# @iss-ai/mcp-center-client

Lightweight browser and Node.js HTTP/WebSocket client for MCP Center's Control API (`/api/*`), WebSocket event stream (`/ws`), and Open API (`/api/v1/*`).

## Installation

```bash
pnpm add @iss-ai/mcp-center-client
```

## Quick Start

```ts
import { createMcpCenterClient } from '@iss-ai/mcp-center-client'

const client = createMcpCenterClient({
  baseUrl: 'http://localhost:8899'
})

const state = await client.getState()
const result = await client.v1.callTool({
  tool: 'files__fs_read',
  arguments: { path: 'package.json' }
})
```
