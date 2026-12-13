# System Design

This document describes the runtime model, v4 configuration schema, discovery and endpoint resolution, gateway interception pipeline, transport layers, Electron desktop hosting, and persistence/fault-isolation mechanisms. See [architecture.md](architecture.md) for package boundaries and [control-api.md](control-api.md) for the HTTP/WS API reference.

## 1. Runtime Model

A single `mcp-center` process wraps one `CenterRuntime` instance serving all entry points concurrently:

| Entry Point          | Responsibility                                                 | Binding / Mechanism        |
| -------------------- | -------------------------------------------------------------- | -------------------------- |
| stdio MCP            | Direct connection for Claude Desktop, Cursor, Windsurf         | Process `stdin` / `stdout` |
| Local HTTP Exits     | Streamable HTTP `/mcp/<id>` for scripts and HTTP MCP clients   | `127.0.0.1:8899`           |
| Relay Client         | Outbound WebSocket connection to relay for Web / remote AI     | Outbound only (no listen)  |
| Console Server       | REST API + `/ws` real-time push + static Web UI assets         | `127.0.0.1:8899`           |
| Managed Subprocesses | On-demand local relay (`apps/worker`) and `cloudflared` tunnel | Child processes            |

Every tool invocation flows through four stages:

```text
Request → Endpoint View & Gateway (name resolution / registry lookup / exposure & filter checks)
        → Plugin Pipeline (pre/settle merge → approval pause → audit persistence)
        → Discovery Layer (fetch ready upstream or lazy-connect)
        → Upstream Adapter (builtin / stdio / http / sse)
```

## 2. Configuration Model (v4)

The config file lives at `~/.mcp-center/config.json` (mode `0600`). Override the directory via `MCP_CENTER_HOME` or the exact file path via `MCP_CENTER_CONFIG`.

```ts
interface AppConfig {
  version: 4
  workspace: string // Default workspace for built-in tools (safe home fallback on desktop)
  uiPort: number // Console & local HTTP exit port (1024-65535, default 8899)
  relayUrl: string // Outbound relay URL (default http://127.0.0.1:8787)
  channel: string // Default channel secret (8-64 chars; also serves as access credential)
  autoConnect: boolean // Auto-connect to relay on startup
  approvalSound: boolean // Play chime when a new approval arrives (default true)
  locale: 'auto' | LocaleCode // UI language ('auto' detects browser/system; 16 locales)
  theme: 'auto' | 'light' | 'dark' // Appearance theme (default 'auto' follows OS)
  approvalTimeoutMs: number // Manual approval timeout (default 120000ms)
  shellTimeoutMs: number // Foreground shell command timeout (default 120000ms)
  mcpTimeoutMs: number // Default upstream MCP connect & call timeout (default 120000ms)
  mcpProbeTimeoutMs: number // Background resources/prompts probe timeout (default 10000ms)
  relayTimeoutMs: number // Per-request relay forwarding timeout (default 150000ms)
  maxOutputChars: number // Built-in tool output truncation limit (default 30000)
  servers: ServerEntry[] // MCP server registry
  endpoints: Endpoint[] // User-defined groups
  ingress: IngressConfig // Public ingress (local / cloudflare-quick / cloudflare-named / custom)
  plugins: Record<string, unknown> // Plugin config map (opaque to core)
  createdAt: string
  updatedAt: string
}
```

### Migrations & Atomic Persistence

- **Forward-only automatic migrations**:
  - `v1` top-level `policy` → moved into `plugins['policy-guard']` (and rules compiled from v1 to v2);
  - `v2` missing `servers` → backfills built-in sources;
  - `v3` monolithic `local` built-in → split into `files` / `git` / `shell` / `center` while preserving enabled flags and timeouts;
  - `v3` missing `endpoints` → backfills default `all` group;
  - Legacy `~/.mcp-bridge/config.json` → one-time read-only migration on first startup;
  - Legacy `*.trycloudflare.com` stored in `relayUrl` → moved to `ingress` while resetting `relayUrl` to local relay.
- **Atomic writes**: Writes to a sibling `*.tmp` file and swaps via `fs.renameSync`. Corrupted JSON files are automatically backed up to `config.json.broken-<timestamp>` before falling back to defaults.

## 3. Registry & Discovery

### Registry Constraints

- `id` must match `^[a-z][a-z0-9-]{1,31}$` (no underscores, since `__` separates `<mcpId>__<tool>`), globally unique.
- `stdio` requires `command`; `http` / `sse` requires a valid `url`. Irrelevant transport fields are pruned during normalization.
- Invalid entries are skipped with a warning log rather than blocking daemon startup.

### Discovery & Hot-Reload State Machine

```text
idle ──refresh──▶ connecting ──ok──▶ ready
                      │                │
                      └──fail──▶ error ◀┘
disabled (enabled=false, not connected)
```

- **Concurrent deduplication & fault isolation**: Refresh calls for the same upstream are deduplicated; one failing server never blocks others.
- **Lazy connect**: Incoming calls trigger `upstreamFor()` on demand if the target server is not yet ready.
- **Hot updates (`notifications/tools/list_changed`)**: `stdio`, `http`, and `sse` adapters subscribe to tool-list notifications, re-fetch `tools/list` on the existing connection without restarting processes, and broadcast `notifications/tools/list_changed` downstream.
- **Capability probing**: Once ready, upstreams are probed for `resources/list` and `prompts/list` within `mcpProbeTimeoutMs`; `-32601` (Method not found) is treated as empty rather than an error.

## 4. Endpoints, Groups & Naming

- **Derived per-MCP exits (`kind: 'mcp'`)**: Computed live at `/mcp/<id>` (not persisted in `endpoints`), exposing flat tool names by default.
- **User groups (`kind: 'group'`)**: Persisted in `config.endpoints`; support `sources: '*'` (auto-includes future MCPs) or explicit MCP ID arrays, secondary `tools.allow/deny` filters, and optional **dedicated per-group `channel`** secrets.
- **Naming resolution**: `naming: 'auto'` uses flat names when a group contains a single MCP and `<mcpId>__<tool>` for multiple MCPs. Resolution checks exact flat matches first, then splits on the first `__`.
- **Transport constraints**: At most one enabled endpoint may declare `stdio` at a time; HTTP and Relay support unlimited concurrent endpoints.

## 5. Gateway & Two-Phase Pipeline

1. **Resolution & validation**: Verifies endpoint existence, MCP registration, `enabled` status, `expose` flag (on endpoint paths), and `tools.allow/deny` (`deny` takes precedence; supports `*` and `?` wildcards).
2. **Two-phase interception (`Pipeline`)**:
   - Gateway phase (`pre`): runs `PluginHost.intercept()` with `serverId`, `tool`, and `arguments` for all sources;
   - Executor phase (`settle`): built-in tools supply `operation`, `command`, and `targetPath` before executing side effects;
   - `AsyncLocalStorage` links both phases into a single session, merging by strictest decision (`deny > ask > allow`) and queuing `ask` at most once.
3. **Approval queue**: `ask` suspends the call and pushes an `approval` event over `/ws`. Approving resumes execution; denying or exceeding `approvalTimeoutMs` returns `isError: true` without dropping the MCP session.

## 6. Transports & Public Ingress

- **stdio**: Low-level MCP `Server` bound to `stdin`/`stdout` for one endpoint (`--endpoint=<id>`). Under `--no-control`, `fs.watch` hot-reloads config file changes.
- **Local Streamable HTTP**: Mounted at `/mcp/<id>` on the console port with per-endpoint session pools and live list-change notifications.
- **Relay (`apps/worker`)**: Outbound WebSocket dial to `/ws?channel=<token>` with 20s heartbeats and exponential backoff reconnects. Remote clients connect via `POST /mcp` with channel and optional endpoint parameters.
- **Public Ingress (`IngressManager`)**: Supports `local`, `cloudflare-quick`, `cloudflare-named`, and `custom` modes. Automatically downloads a standalone `cloudflared` binary into `~/.mcp-center/bin/` if missing. Logs a `warn` audit entry and highlights exposed high-risk tools in the console whenever public exposure transitions from off to on.

## 7. Web Console & Electron Desktop App

- **Console security**: Listens exclusively on `127.0.0.1`, restricts CORS to localhost, and requires the `x-mcp-center: 1` header on all state-mutating requests.
- **Console views**: Overview, MCP Servers, Groups, Tool Debug, Plugins, Approvals, Execution Logs (Audit + Command History), Connection Settings, and System Settings (Theme, 16 Languages, Workspace & Authorized Directories, Ports, Timeouts & Sound).
- **Electron desktop (`apps/electron`)**: Bundles `server`, `worker`, and `web` artifacts into `resources/`, manages child service lifecycles, and exposes only a minimal `preload.ts` bridge (`getInfo`, `openExternal`, `pickDirectory`).

## 8. Persistence & Retention

```text
~/.mcp-center/
  config.json                     Main configuration (0600, atomic rename)
  runtime.json                    Active daemon metadata (removed on clean exit)
  logs/audit-YYYY-MM-DD.json      Daily JSON audit logs (30-day automatic pruning)
  commands/YYYY-MM-DD.json        Daily JSON shell command history (30-day pruning)
  trash/                          Safe recycle bin for fs_delete
  bin/                            Auto-downloaded binaries (e.g. cloudflared)
```

## 9. Fault Isolation & Recovery

| Failure Scenario             | System Behavior                                                             |
| ---------------------------- | --------------------------------------------------------------------------- |
| Single upstream connect fail | Marks only that server `error` and logs audit; other servers start normally |
| `stdio` child crash          | Fails current call, cleans up dead handle, reconnects lazily on next call   |
| `list_changed` refresh fail  | Marks server `error` while retaining the previous tool catalog              |
| Plugin throws / rejects      | Isolated as `deny` naming the faulty plugin so errors never fail open       |
| Approval unanswered          | Expires at `approvalTimeoutMs` and cancels the call with `isError: true`    |
| Corrupted config file        | Backed up to `config.json.broken-*` and falls back to safe defaults         |
| Relay disconnect             | Exponential backoff auto-reconnect with live status updates in console      |
