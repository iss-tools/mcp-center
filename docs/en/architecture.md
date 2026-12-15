# Architecture & Extension Guide

MCP Center is a **local-first MCP registry, aggregator gateway, and policy guard**. Its architecture is built around four strict boundaries:

1. **MCP servers are data, not hardcoded branches**: Whether built-in (`files`, `git`, `shell`, `center`) or external (`stdio`, `http`, `sse`), every MCP enters the system as a registry entry whose capabilities are discovered dynamically via `tools/list`.
2. **The core knows contracts, not implementations**: `packages/core` depends only on the `CenterPlugin` and `McpPackage` contracts; the sole assembly point is `apps/server/src/app.ts`.
3. **Sources (Servers) and Exits (Endpoints) are decoupled**: Servers define _where tools come from_; Endpoints define _what is exposed_. Every MCP derives its own `/mcp/<id>` endpoint automatically, and users can create Groups to bundle multiple MCPs.
4. **Directories define roles**: `apps/` holds runnable processes, `packages/` holds core libraries, `mcps/` holds built-in toolsets, and `plugins/` holds policy plugins.

## Workspace Structure (15 Packages)

- **External Primary Entrypoints (4)**: `@iss-ai/mcp-center` (`apps/server`), `@iss-ai/mcp-center-sdk` (`packages/sdk`), `@iss-ai/mcp-center-ui` (`packages/ui`), `@iss-ai/mcp-center-client` (`packages/client`)
- **Internal / Advanced Modules (11)**: `packages/shared`, `packages/plugin-sdk`, `packages/mcp-kit`, `packages/core`, `mcps/files`, `mcps/git`, `mcps/shell`, `plugins/policy-guard`, `apps/worker`, `apps/web` (private), `apps/electron` (private)

```text
apps/                   Runnable applications
├── server/             Main process & library (@iss-ai/mcp-center): stdio MCP + HTTP exits + Console API + Tunnel manager (bin: mcp-center)
├── web/                Private standalone Vite shell consuming @iss-ai/mcp-center-ui (static bundle)
├── worker/             Lightweight relay: channel-keyed outbound WebSocket rooms forwarding JSON-RPC
└── electron/           Electron desktop shell: managed local services, native dialogs & installers

packages/               Core, SDK, Client & UI libraries (not launched directly)
├── shared/             Pure TypeScript types, control DTOs, constants, and helpers (Node.js helpers isolated under @iss-ai/mcp-center-shared/node)
├── plugin-sdk/         Plugin contract: CenterPlugin / PluginHost / CallContext / GuardContext
├── mcp-kit/            Toolset scaffolding: McpPackage, adaptToolMap adapter, unified registration, guard & path helpers
├── core/               Core engine: registry, discovery, gateway, endpoints, pipeline, approvals, audit, ConfigStore, migration
├── client/             Lightweight browser/Node.js HTTP & WebSocket client (@iss-ai/mcp-center-client, depends only on shared)
├── sdk/                Outermost full-capability extension facade (@iss-ai/mcp-center-sdk): embedded runtime, custom MCPs/plugins/stores & /client forwarding
└── ui/                 Self-contained embeddable Vue 3 + UnoCSS + Reka UI console library (@iss-ai/mcp-center-ui)

mcps/                   Built-in toolsets (assembled as builtin MCPs in apps/server)
├── files/              fs_list / fs_tree / fs_stat / fs_find / fs_search / fs_read / fs_write / fs_append / fs_edit / fs_mkdir / fs_move / fs_copy / fs_delete
├── git/                git_status / git_diff / git_log / git_show / git_blame / git_remote / git_branch / git_branch_delete / git_add / git_restore / git_reset / git_checkout / git_merge / git_stash / git_commit / git_fetch / git_pull / git_push
└── shell/              sh_which / sh_run / sh_job_list / sh_job_output / sh_job_wait / sh_job_kill

plugins/                In-process policy plugins
└── policy-guard/       Directory boundaries, regex command rules, MCP/tool rules & explainable simulator
```

## Layering & Dependency Direction

```mermaid
flowchart TB
  Electron["apps/electron<br/>Desktop Shell · Manages server / worker · Hosts web"]
  Web["apps/web<br/>Vue 3 Console (HTTP / WS only)"]
  Worker["apps/worker<br/>Standalone Relay (channel-keyed JSON-RPC forwarding)"]
  Server["apps/server<br/>CLI · stdio / HTTP / Relay · Console API · Sole Assembly Point"]
  Core["packages/core<br/>Registry · Discovery · Gateway · Endpoint · Pipeline · Approvals · Audit"]
  Kit["packages/mcp-kit<br/>McpPackage / Registrar"]
  Sdk["packages/plugin-sdk<br/>CenterPlugin / PluginHost"]
  Client["packages/client<br/>Control &amp; Open API HTTP/WS Client"]
  Mcps["mcps/files · git · shell"]
  Plugin["plugins/policy-guard"]
  Shared["packages/shared<br/>Pure Types &amp; Helpers (+ /node subpath)"]

  Electron -.Manages.-> Server & Worker
  Web -.HTTP / WS.-> Server
  Worker -.WebSocket.-> Server
  Server --> Core & Kit & Mcps & Plugin
  Core --> Kit & Sdk
  Plugin --> Sdk
  Client --> Shared
  Kit & Sdk & Core & Server & Worker & Web --> Shared
```

Dependencies flow strictly in one direction: `shared → plugin-sdk → mcp-kit → core → apps/server`, while `packages/client` and `packages/ui` depend only on `shared` (`ui → client → shared`). Neither `apps/web` nor `apps/electron` imports any backend runtime code.

## Package Responsibilities

| Package                | Responsibilities                                                                                                                          | Explicitly Out of Scope                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `packages/shared`      | Config v4 types, console DTOs, endpoints, registry, catalog, policy, status, tool-name splitting, plus `/node` subpath for Node helpers   | No runtime awareness; root entry is 100% browser-safe             |
| `packages/plugin-sdk`  | `CenterPlugin` contract, `PluginHost` (defaults, normalization, strictest-wins merge, fault isolation)                                    | No concrete security rules                                        |
| `packages/mcp-kit`     | `McpPackage` contract, `adaptToolMap` adapter, unified registration wrapper (guard + audit + timing + error normalization), path helpers  | No concrete domain tools                                          |
| `packages/core`        | Registry, discovery & hot reload, gateway, endpoint views, approval queue, audit & command history, v4 migration, `center` diagnostics    | No HTTP/port listening, no UI awareness, no concrete plugins/mcps |
| `mcps/*`               | Pure domain functions, Zod schemas, and `toolMap` exports (`zod`-only dependency)                                                         | No `mcp-kit` / `core` / MCP SDK imports, no policy logic          |
| `plugins/policy-guard` | Directory boundaries, command regexes, MCP/tool rules, and `explain` simulation                                                           | No dependency on `core` or `server`                               |
| `apps/server`          | stdio / Streamable HTTP / Relay transports, Console API & static UI hosting, Cloudflare tunnels, sole assembly point                      | No business policy rules                                          |
| `apps/worker`          | Channel room management, `POST /mcp` JSON-RPC forwarding, health check                                                                    | No tool inspection, no result caching                             |
| `packages/client`      | Lightweight browser/Node.js Control API, WebSocket realtime, and Open API `/api/v1` client                                                | No Node-only APIs, no UI framework dependencies                   |
| `packages/sdk`         | Outermost extension facade: `createMcpCenter` builder, custom MCP/plugin/store helpers, in-process domain APIs, plus `/client` forwarding | Not imported by `core`, `server`, or `ui` (outer extension layer) |
| `packages/ui`          | Self-contained 16-language Vue 3 console library, theme switcher, custom i18n/storage/transport adapters, UnoCSS preset                   | No backend source imports, no `packages/sdk` dependency           |
| `apps/web`             | Thin standalone Vite shell mounting `@iss-ai/mcp-center-ui` for static hosting                                                            | No backend source imports                                         |
| `apps/electron`        | Desktop window, lifecycle management, bundled server/worker hosting, native directory picker                                              | No protocol or policy logic                                       |

## Key Source Layout

```text
apps/server/src/
  index.ts                   Pure programmatic library exports (startMcpCenter, ConfigStore, types; zero side effects)
  app.ts                     Sole assembly point (plugins + mcps), config watch, transports, graceful shutdown
  cli.ts                     CLI argument parsing & process lifecycle (bin: mcp-center)
  mcp/gateway-server.ts      Low-level MCP Server serving live tools/list & tools/call views
  transports/stdio.ts        Desktop client stdio transport (single process, single endpoint)
  transports/http-exit.ts    /mcp/<id> Streamable HTTP exits and session pool
  transports/relay-client.ts Outbound WebSocket client, heartbeat, exponential backoff, hot notifications
  console/server.ts          127.0.0.1 console HTTP server, CORS, write header gate, /ws broadcast
  console/routes/            state / servers / endpoints / tools / policy / config / relay / ingress
  console/static.ts          Serves bundled public/ console static assets
  ingress/                   cloudflared auto-download & auth, quick/named tunnels, managed local relay

apps/electron/src/
  main.ts                    Main process: managed services, BrowserWindow, IPC (directory picker / links)
  preload.ts                 Minimal secure bridge exposing window.mcpCenterDesktop

packages/ui/src/
  McpConsole.vue             Full embeddable console shell (sidebar nav, banners, approval popup stack, setup guide)
  McpCenterProvider.vue      Provider component configuring baseUrl, auth headers, i18n overrides & persistence adapters
  views/                     Overview / Mcp / Groups / Tools / Api / Plugin / Approvals / Logs / Settings / SystemSettings
  composables/               useCenter (HTTP+WS state), useI18n (16 languages), useTheme (auto/light/dark)
  i18n/                      zh-CN.ts / en.ts / messages.ts (16 locale dictionaries)

packages/core/src/
  config/                    v1→v4 migration, atomic writes (tmp + rename, 0600), desktop safe workspace fallback
  registry/                  Registry persistence and transport-specific field normalization
  discovery/                 Connection pool, tools/list aggregation, resources/prompts probe, list_changed reload
  endpoint/                  Derived per-MCP exits, group views, tool naming resolution
  gateway/                   Tool resolution, exposure checks, pipeline invocation, upstream forwarding
  pipeline/                  AsyncLocalStorage two-phase interception session, approvals, audit logging
  approvals/                 In-memory approval queue with timeout expiry
  audit/                     AuditLogger (daily JSON + 30-day pruning) & CommandHistoryStore
  upstream/                  builtin / stdio / http / sse adapters
  builtin/                   Diagnostics toolset (probe_echo / center_info / policy_check)
  runtime.ts                 CenterRuntime facade & event emitter
```

## Key Design Decisions

- **Built-in toolsets are first-class MCP registry entries**: Each built-in toolset (`files`, `git`, `shell`, `center`) registers with `transport: 'builtin'`, sharing the exact same discovery, endpoint, naming, and interception path as external MCPs. Only `transport` is locked; users can freely disable or remove any built-in MCP.
- **Two-phase unified interception pipeline**: Every call first runs `pre` interception at the gateway layer (`serverId`, `tool`, `arguments`). Built-in tools then supply `operation`, `command`, and `targetPath` for `settle` interception right before execution. `Pipeline` binds both phases via `AsyncLocalStorage` into one decision so a single rule table governs both built-in and external MCPs while prompting `ask` only once.
- **Endpoints are live views, not static snapshots**: Per-MCP exits are derived on the fly via `serverEndpoint()` without persisting to disk. Groups are persisted, while their tool lists are computed dynamically on every `tools/list` call. Single-MCP endpoints expose flat names (`fs_read`); multi-MCP groups prefix with `<mcpId>__<tool>` to avoid collisions.
- **Single-channel multiplexing & isolated group secrets**: By default, one relay tunnel multiplexes all endpoints via `?channel=<token>&endpoint=<id>`. For groups shared externally, enabling a **Dedicated Access Secret** locks the URL to a group-specific `channel`, preventing clients from switching endpoints.
- **Headless CLI hot-sync**: When IDEs launch `mcp-center --no-control`, the process watches `~/.mcp-center/config.json` and hot-reloads policy and MCP changes saved from the Web Console or Electron app.

## Extension Points

### 1. Adding External MCP Servers (Zero Code)

Paste standard JSON in the **MCP Servers** page or call `POST /api/servers` / `POST /api/servers/import`. The server persists immediately, discovers tools, and broadcasts `notifications/tools/list_changed`.

### 2. Adding a Built-in Toolset (`mcps/<domain>`)

Structure `mcps/<domain>/src/` into `types.ts`, `helpers.ts`, `actions.ts`, `schema.ts`, and `index.ts` (depending only on `zod`, exporting pure functions, schemas, and `<domain>ToolMap`), then adapt it with `adaptToolMap()` in `apps/server/src/builtin-mcps.ts` and add it to `builtinMcps`.

### 3. Adding a Policy Plugin (`CenterPlugin`)

Implement `CenterPlugin` in `plugins/<name>/src/index.ts` and register it in `new PluginHost([...])` inside `apps/server/src/app.ts`. Config persistence, console summary display, and strictest-wins decision merging work automatically.

### 4. Adding a Transport Protocol

1. Extend `ServerTransport` in `packages/shared/src/registry.ts`.
2. Implement an `Upstream` adapter in `packages/core/src/upstream/` and wire it in `createUpstream()`.
3. Add validation and field pruning rules in `packages/core/src/registry/normalize.ts`.

Gateway, discovery, endpoints, and console layers require no changes.
