# Control HTTP & WebSocket API

The local console API listens on `http://127.0.0.1:8899` (loopback only) and uses JSON for all requests and responses.

Three universal conventions apply:

- **Write protection (`x-mcp-center: 1`)**: Every `POST`, `PUT`, and `DELETE` request must include the `x-mcp-center: 1` header; missing headers return `400` to prevent CSRF.
- **Unified error payload**: `{ "error": "reason" }` with the appropriate 4xx/5xx HTTP status code.
- **Partial config patches**: Send only changed fields to avoid overwriting live tunnel or timestamp state managed by the server.

## Endpoint Summary

| Method         | Path                                                | Description                                                             |
| -------------- | --------------------------------------------------- | ----------------------------------------------------------------------- |
| `GET`          | `/api/health`                                       | Health check and version                                                |
| `GET`          | `/api/state`                                        | Full state snapshot (config, status, catalog, plugins, approvals, logs) |
| `GET`          | `/api/logs?limit=200`                               | Recent audit and runtime logs                                           |
| `DELETE`       | `/api/logs`                                         | Clear in-memory log buffer (daily disk archives are preserved)          |
| `GET`          | `/api/commands?date=YYYY-MM-DD&limit=200`           | Shell command execution history and archived dates                      |
| `GET`          | `/api/approvals`                                    | Pending approvals and last 30 historical decisions                      |
| `POST`         | `/api/approvals/:id`                                | Approve (`allow`) or deny (`deny`) a pending approval                   |
| `GET`          | `/api/servers`                                      | MCP server list (config + runtime state + derived exit + capabilities)  |
| `POST`         | `/api/servers`                                      | Register a single MCP server                                            |
| `POST`         | `/api/servers/import`                               | Transactional batch import of MCP servers                               |
| `PUT`          | `/api/servers/:id`                                  | Partial update of an MCP server                                         |
| `DELETE`       | `/api/servers/:id`                                  | Delete an MCP server (including built-in servers)                       |
| `POST`         | `/api/servers/:id/refresh`                          | Reconnect and refresh tools/capabilities for an MCP server              |
| `GET`          | `/api/catalog`                                      | Read-only exposed tool catalog                                          |
| `GET`          | `/api/endpoints`                                    | All endpoints (user groups + derived per-MCP exits)                     |
| `POST`         | `/api/endpoints`                                    | Create a custom group                                                   |
| `PUT`          | `/api/endpoints/:id`                                | Update a custom group                                                   |
| `POST`         | `/api/endpoints/:id/rotate-channel`                 | Rotate a group's dedicated channel secret                               |
| `DELETE`       | `/api/endpoints/:id`                                | Delete a custom group (cannot delete derived per-MCP exits)             |
| `GET`          | `/api/tools?endpoint=<id>`                          | Full catalog or client-visible tools for a specific endpoint            |
| `POST`         | `/api/tools/call`                                   | Invoke a tool directly by MCP server or by endpoint                     |
| `POST`         | `/api/policy/evaluate`                              | Dry-run policy simulation (no execution, no approval queued)            |
| `GET`          | `/api/policy/stats`                                 | Rule hit counts across the last 800 audit log entries                   |
| `PUT` / `POST` | `/api/config`                                       | Partial update for system, connection, and plugin settings              |
| `POST`         | `/api/relay/local/start` \| `stop`                  | Start or stop the managed local relay process                           |
| `POST`         | `/api/relay/connect` \| `disconnect` \| `reconnect` | Control the center's outbound relay connection                          |
| `POST`         | `/api/relay/rotate-channel`                         | Rotate the global channel secret and reconnect                          |
| `POST`         | `/api/ingress/auth/login`                           | Start a Cloudflare browser authorization session                        |
| `POST`         | `/api/ingress/tunnel/start` \| `stop`               | Start (quick or named) or stop Cloudflare Tunnel                        |
| `POST`         | `/api/ingress/custom`                               | Configure a custom tunnel or reverse-proxy public origin                |
| `POST`         | `/api/ingress/local`                                | Clear public ingress and return to local-only mode                      |
| `WS`           | `/ws`                                               | Real-time state snapshot and incremental event stream                   |

## State, Logs & Command History

### `GET /api/health`

```json
{ "ok": true, "version": "0.1.0" }
```

### `GET /api/state`

Returns `StatePayload` containing:

- `config`: Full `AppConfig` (`locale`, `theme`, `approvalSound`, `servers`, `endpoints`, `ingress`, `plugins`, etc.)
- `status`: `RuntimeStatus` (version, workspace, ports, config path, tool/server counts, `relay`, `localRelay`, `ingress`, `exposure`)
- `servers`: `ServerState[]`
- `endpoints`: `EndpointSummary[]`
- `catalog`: `CatalogTool[]`
- `plugins`: `PluginInfo[]`
- `approvals`: Currently pending `ApprovalRequest[]`
- `logs`: Most recent 200 `LogEntry[]`
- `tools`: Array of all exposed tool names

### `GET /api/logs` & `DELETE /api/logs`

- `GET /api/logs?limit=200` returns `{ "logs": LogEntry[] }`.
- `DELETE /api/logs` clears the in-memory ring buffer while keeping `~/.mcp-center/logs/audit-YYYY-MM-DD.json` intact.

### `GET /api/commands`

Queries daily archived shell command records (`~/.mcp-center/commands/YYYY-MM-DD.json`):

- Query params: `date=YYYY-MM-DD` (optional; omit for recent cross-day summary), `limit=200` (optional).
- Response: `{ "dates": ["2026-12-12", ...], "commands": CommandRecord[] }`.

## Approvals

- `GET /api/approvals`: Returns `{ "pending": ApprovalRequest[], "history": ApprovalRequest[] }` (last 30 records).
- `POST /api/approvals/:id`: Body `{ "decision": "allow" | "deny" }`. Returns `200 { ok: true, approval }`; invalid decision returns `400`, missing/already-resolved approval returns `404`.

## MCP Registry

### `GET /api/servers`

Returns all registered MCP servers (merged with runtime `state`, derived `endpoint`, flat `toolNames`, and `capabilities` including `tools`, `resources`, `prompts`, and `guard`) plus the current catalog.

### `POST /api/servers` & `POST /api/servers/import`

- `POST /api/servers` (single registration) example body:

```json
{
  "id": "echo",
  "name": "Echo",
  "transport": "stdio",
  "command": "node",
  "args": ["scripts/e2e/fixtures/echo-mcp.mjs"],
  "enabled": true,
  "expose": true
}
```

- `POST /api/servers/import` (transactional batch import; if any entry fails validation, the entire batch rolls back with `400`) example body:

```json
{
  "servers": [
    {
      "id": "docs",
      "name": "Docs",
      "transport": "http",
      "url": "https://mcp.example.com/mcp"
    }
  ]
}
```

### `PUT /api/servers/:id`, `DELETE /api/servers/:id`, `POST /api/servers/:id/refresh`

- `PUT` accepts partial patches; passing `{}`, `[]`, or `""` explicitly clears the field. `transport` is immutable for `builtin` entries.
- `DELETE` removes any MCP server (including built-ins); its derived endpoint immediately returns `404`.
- `POST /:id/refresh` forces reconnect, refreshes `tools/list` and capabilities, and broadcasts a `catalog` update.

## Endpoints & Groups

### `GET /api/endpoints`

Returns both user groups (`kind: "group"`) and derived per-MCP exits (`kind: "mcp"`). Derived exits cannot be modified or deleted via `/api/endpoints/:id`.

### `POST /api/endpoints` & `PUT /api/endpoints/:id`

Key fields:

- `id`: `^[a-z][a-z0-9-]{1,31}$`, unique across all MCPs and groups;
- `sources`: `'*'` or an array of MCP IDs;
- `naming`: `'auto'` (default) | `'qualified'` | `'flat'`;
- `transports`: non-empty subset of `['stdio', 'http', 'relay']` (at most one enabled endpoint may use `stdio`);
- `channel`: optional dedicated secret generated and locked to this group;
- `tools`: optional `{ allow?: string[], deny?: string[] }`.

### `POST /api/endpoints/:id/rotate-channel` & `DELETE /api/endpoints/:id`

- `rotate-channel`: Generates a new dedicated `channel` secret for the group and invalidates the previous one.
- `DELETE`: Deletes a user group; calling on a derived per-MCP exit returns `400`.

## Tool Debugging & Direct HTTP Calls

### `GET /api/tools`

Without parameters, returns the full catalog. With `?endpoint=<id>`, returns the exact tools and names visible to clients connected to that endpoint (`404` if missing, `409` if disabled).

### `POST /api/tools/call`

Accepts either `server` (direct MCP call, bypassing `expose` and `tools.allow/deny`) or `endpoint` (full client-equivalent resolution and filtering):

```json
{
  "server": "files",
  "tool": "fs_read",
  "arguments": { "path": "README.md" }
}
```

Returns `{ "ok": boolean, "target": {...}, "durationMs": number, "result": CallToolResult }`. When a tool returns `isError: true`, HTTP status remains `200` with `ok: false`.

## Policy Simulation & Stats

- `POST /api/policy/evaluate`: Accepts `{ serverId?, tool, operation?, command?, targetPath?, arguments? }`, runs `Pipeline.explain`, and returns `{ ok, target, operation, decision, reason, ruleId, steps }` without executing or queuing approvals.
- `GET /api/policy/stats`: Aggregates hit counts, decisions, and latest timestamps by `ruleId` across the last 800 audit entries.

## Config, Relay & Public Ingress

### `PUT /api/config` (`POST` alias)

Accepts partial patches for `workspace`, `uiPort`, `relayUrl`, `channel`, `autoConnect`, `approvalSound`, `locale`, `theme`, timeouts, `maxOutputChars`, and `plugins`. Returns `{ ok: true, config, restartRequired }`.

- Passing `servers` or `endpoints` returns `400` (use `/api/servers` and `/api/endpoints` instead).
- Updating only `plugins['policy-guard'].roots` preserves existing rules.

### Relay & Public Ingress Endpoints

- Relay control: `POST /api/relay/local/start`, `stop`, `connect`, `disconnect`, `reconnect`, `rotate-channel`.
- Public ingress: `POST /api/ingress/auth/login` (Cloudflare browser login), `POST /api/ingress/tunnel/start` (optional `{ hostname }` for named tunnel; returns `202` and streams progress over `/ws`), `POST /api/ingress/tunnel/stop`, `POST /api/ingress/custom` (`{ origin, useAsRelay? }`), `POST /api/ingress/local`.

## WebSocket `/ws`

Emits an initial `snapshot` (`StatePayload`) on connect, followed by incremental events:

| Event `type`        | Payload                  | Trigger                                       |
| ------------------- | ------------------------ | --------------------------------------------- |
| `snapshot`          | `StatePayload`           | Initial connection                            |
| `log`               | `LogEntry`               | New audit or runtime log entry                |
| `approval`          | `ApprovalRequest`        | New pending approval                          |
| `approval-resolved` | `ApprovalRequest`        | Approval allowed, denied, or expired          |
| `config`            | `AppConfig`              | Configuration saved or reloaded               |
| `catalog`           | _(none)_                 | Tool catalog or endpoint views changed        |
| `status`            | Optional `RuntimeStatus` | Relay, local relay, or ingress status changed |
