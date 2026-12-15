# @iss-ai/mcp-center

Self-hosted, local-first Model Context Protocol (MCP) gateway, hub, proxy, zero-trust policy guard, and external `/api/v1/*` integration server.

## Quick Start (CLI)

```bash
npx @iss-ai/mcp-center --workspace /path/to/project
```

Or install globally:

```bash
npm install -g @iss-ai/mcp-center
mcp-center --ui-port 8899
```

## Programmatic Usage (Embed in Node.js)

```ts
import { startMcpCenter, type AuditStore, type CommandStore, type ConfigStore } from '@iss-ai/mcp-center'

const center = await startMcpCenter({
  stdio: false,
  control: true,
  uiPort: 8899,
  workspace: process.cwd(),
  writeRuntimeInfo: false,
  silent: true
  // Optional: plug in custom persistence adapters
  // configPath: '/path/to/config.json',
  // configStore: myDatabaseConfigStore,
  // auditStore: myAuditStore,
  // commandStore: myCommandStore,
})

console.log('MCP Center running at:', center.control?.url)

// Graceful shutdown
await center.close()
```

## License

MIT
