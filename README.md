<p align="center">
  <img src="./docs/assets/hero-en.svg" alt="MCP Center — Local MCP Control Plane & Gateway" width="100%" />
</p>

<h1 align="center">MCP Center</h1>

<p align="center">
  <strong>Local-First Model Context Protocol (MCP) Gateway, Hub &amp; Zero-Trust Policy Guard</strong><br />
  Register MCP servers once, compose clean endpoints &amp; groups, and connect Claude Desktop, Cursor, Windsurf, Web AI, and custom agents with centralized approvals &amp; auditing.
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a> · <a href="./docs/en/architecture.md">Architecture</a> · <a href="./docs/en/control-api.md">Control API</a> · <a href="./docs/en/plugins.md">Policy Guard</a>
</p>

<p align="center">
  <code>Model Context Protocol</code> · <code>Node.js &gt;= 20.19</code> · <code>pnpm 9.12</code> · <code>TypeScript</code> · <code>Vue 3</code> · <code>Electron 35</code> · <code>16 Languages</code>
</p>

---

**MCP Center** is a self-hosted, local-first **MCP Hub, Aggregator, Proxy & Gateway** that sits between your AI clients and your Model Context Protocol servers.

Web AI clients cannot spawn local `stdio` processes, while desktop IDEs (Claude Desktop, Cursor, Windsurf, Cline) force you to duplicate MCP server definitions across every app with zero centralized guardrails. MCP Center solves the middle layer: **register once, expose anywhere, and govern every tool call through pluggable security policies and human-in-the-loop approvals.**

## Why MCP Center?

| Pain Point                | Without MCP Center                                                     | With MCP Center                                                                                   |
| ------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Config Duplication**    | Copy-paste `mcpServers` JSON into Claude, Cursor, Windsurf separately  | Register every `stdio` / `http` / `sse` server once and reuse across all clients                  |
| **Web AI Local Access**   | Browser-based AI cannot execute local `stdio` tools or read local code | Built-in local relay + one-click Cloudflare Quick/Named Tunnel or custom ingress                  |
| **Tool Name Collisions**  | Multiple MCPs expose overlapping tool names with no namespace control  | Single-MCP endpoints keep clean flat names (`/mcp/files`); multi-MCP groups use `<mcpId>__<tool>` |
| **Unchecked Tool Calls**  | Agents run arbitrary shell commands or edit files outside your project | Pluggable `policy-guard` with `rw`/`ro` directory roots, regex rules &amp; real-time `ask` popups |
| **Debugging &amp; Audit** | Blind trial-and-error inside chat prompts; no execution trail          | Auto-generated JSON Schema debugger, direct `POST /api/tools/call` API &amp; 30-day audit logs    |

## Key Features

### Registry, Endpoints &amp; Aggregation

- **Multi-Protocol Registry (`builtin` / `stdio` / `http` / `sse`)**: Manage local CLI processes alongside remote Streamable HTTP and SSE MCP servers.
- **Instant Batch Import**: Paste standard `mcpServers` or `servers` JSON snippets directly into the console to register multiple servers in seconds.
- **Derived Single-MCP Endpoints &amp; Custom Groups**: Every registered MCP automatically exposes `/mcp/<id>` with flat tool names. Bundle multiple MCPs into custom **Groups** (`/mcp/<groupId>`) with `<mcpId>__<tool>` prefixing, per-group tool filters, and optional isolated channels.
- **Live Tool Discovery**: Subscribes to `notifications/tools/list_changed` for real-time tool catalog updates with lazy reconnect on upstream restarts.

### Zero-Trust Security &amp; Governance

- **Pluggable `policy-guard` Engine**: Enforces workspace directory boundaries (`rw` / `ro`), regex command allow/ask/deny lists, MCP/tool-level rules, and one-click preset rule packs.
- **Human-in-the-Loop Approvals**: Any call evaluated as `ask` pauses execution and surfaces a live approval card in the console/desktop app (with optional alert sound and timeout protection).
- **Explainable Policy Simulator**: Dry-run any tool call and arguments in the UI or via `policy_check` to inspect which exact rule matched before allowing an agent to run it.
- **Structured Audit &amp; Command History**: Daily JSON audit logs and shell execution history with automatic 30-day retention pruning, filtering, and JSON export.

### Connectivity, Debugging &amp; Cross-Platform UI

- **Local Relay + Public Ingress**: Ships with a lightweight local relay (`127.0.0.1:8787`), one-click **Cloudflare Quick / Named Tunnels**, custom reverse-proxy ingress, channel rotation, and public-exposure risk indicators.
- **Interactive Tool Debugger &amp; Direct HTTP API**: Auto-generated forms from each tool's `inputSchema`, raw `CallToolResult` inspector, and stateless `POST /api/tools/call` invocation.
- **Modern Web Console &amp; Native Desktop App**: Vue 3 + UnoCSS + Reka UI console (also published as embeddable `@iss-ai/mcp-center-ui`) with **16 languages** (100% coverage, lazy-loaded locale chunks, automatic browser/OS detection), **System / Light / Dark** themes, and cross-platform **Electron** installers (macOS / Windows / Linux).

## Built-in Toolsets at a Glance

MCP Center ships with four modular built-in MCP servers ready immediately on first launch:

| MCP ID   | Package                        | Included Tools                                                                                                                                                                                                                                    | Purpose                                                                                       |
| -------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `files`  | `@iss-ai/mcp-center-mcp-files` | `fs_list`, `fs_tree`, `fs_stat`, `fs_find`, `fs_search`, `fs_read`, `fs_write`, `fs_append`, `fs_edit`, `fs_mkdir`, `fs_move`, `fs_copy`, `fs_delete`                                                                                             | Sandboxed browsing, tree, search, read/write/append/edit, move/copy, and trash-safe deletes   |
| `git`    | `@iss-ai/mcp-center-mcp-git`   | `git_status`, `git_diff`, `git_log`, `git_show`, `git_blame`, `git_remote`, `git_branch`, `git_branch_delete`, `git_add`, `git_restore`, `git_reset`, `git_checkout`, `git_merge`, `git_stash`, `git_commit`, `git_fetch`, `git_pull`, `git_push` | Full Git workflow: inspect, blame, stage/restore/reset, branch/merge/stash, commit &amp; sync |
| `shell`  | `@iss-ai/mcp-center-mcp-shell` | `sh_which`, `sh_run`, `sh_job_list`, `sh_job_output`, `sh_job_wait`, `sh_job_kill`                                                                                                                                                                | Controlled shell execution, command lookup, and background job lifecycle management           |
| `center` | `@iss-ai/mcp-center-core`      | `probe_echo`, `center_info`, `policy_check`                                                                                                                                                                                                       | Gateway diagnostics, active config inspection, and policy dry-runs                            |

## Architecture

```mermaid
flowchart TB
  Clients["MCP Clients<br/>Claude Desktop · Cursor · Windsurf · Web AI · Custom Agents"]
  Stdio["stdio Transport"]
  Http["Local Streamable HTTP<br/>/mcp/id"]
  Relay["Relay &amp; Public Ingress<br/>Cloudflare / Custom Tunnel"]
  Endpoints["Endpoints &amp; Groups<br/>Derived /mcp/mcpId · Persisted /mcp/groupId"]
  Gateway["Gateway &amp; Tool Naming<br/>Flat (single MCP) / mcpId__tool (multi-MCP)"]
  Pipeline["Plugin Pipeline<br/>policy-guard · Approval Queue · Audit Log"]
  Discovery["Discovery &amp; Runtime<br/>tools/list · Hot list_changed · Lazy Reconnect"]
  Registry["MCP Registry<br/>builtin (files / git / shell / center) · stdio · http · sse"]

  Clients --> Stdio & Http & Relay
  Stdio & Http & Relay --> Endpoints
  Endpoints --> Gateway --> Pipeline --> Discovery --> Registry
```

## Quick Start

Requires **Node.js `>= 20.19`** and **pnpm `9.x`**.

### 1. Run Web Console + Local Gateway

```bash
pnpm install
pnpm run build
pnpm run dev
```

| Service                               | Default Address  |
| ------------------------------------- | ---------------- |
| **Vite Dev Console**                  | `localhost:5173` |
| **Production Console &amp; HTTP MCP** | `127.0.0.1:8899` |
| **Local Relay (`apps/worker`)**       | `127.0.0.1:8787` |

### 2. Run with Docker / Docker Compose

```bash
# Build & start in detached mode (persists config/logs in a named volume)
docker compose up -d --build

# Or mount a specific host workspace directory
MCP_CENTER_HOST_WORKSPACE=/path/to/your/project docker compose up -d
```

Or run directly with Docker CLI:

```bash
docker build -t iss-ai/mcp-center:latest .
docker run -d --name mcp-center \
  -p 8899:8899 \
  -p 8787:8787 \
  -v mcp-center-data:/data/mcp-center \
  -v "$(pwd)":/workspace \
  iss-ai/mcp-center:latest
```

- When accessing from a LAN IP, reverse proxy domain, or custom host port, pass `MCP_CENTER_ALLOWED_HOSTS` and `MCP_CENTER_ALLOWED_ORIGINS` (comma-separated, or `*` for trusted private networks).
- To run the standalone relay container alongside it, start with `docker compose --profile relay up -d`.

### 3. Run or Package the Electron Desktop App

```bash
# Development mode (auto-launches local server & relay)
pnpm run dev:electron

# Stage self-contained resources (server + worker + web)
pnpm run build:electron

# Build native installers for your OS
pnpm run dist:mac    # macOS (.dmg / .zip)
pnpm run dist:win    # Windows (.exe / portable)
pnpm run dist:linux  # Linux (.AppImage / .deb)
```

### First-Run State Directory

On first launch, MCP Center initializes `~/.mcp-center/` with owner-only permissions (`0600` on `config.json`):

```text
~/.mcp-center/
├── config.json          # v4 config: registered MCPs, groups, policy-guard rules, channel token
├── logs/                # Daily structured JSON audit logs (30-day retention)
└── commands/            # Daily shell execution history (30-day retention)
```

## Connecting Clients

### Claude Desktop / Cursor / Windsurf (`stdio`)

Point your desktop client to `mcp-center` with `--endpoint=all --no-control` (or target a specific group like `--endpoint=coding`):

```json
{
  "mcpServers": {
    "mcp-center": {
      "command": "mcp-center",
      "args": ["--endpoint=all", "--no-control"]
    }
  }
}
```

In `--no-control` mode, `mcp-center` watches `~/.mcp-center/config.json` and hot-reloads server and policy updates automatically whenever you edit them in the console or desktop app.

### Local Streamable HTTP Clients

Connect any Streamable HTTP MCP client directly to the local console port (`127.0.0.1:8899`):

- **Single MCP (flat tool names)**: `/mcp/files`
- **Custom Group (prefixed tool names)**: `/mcp/coding`
- **All Enabled MCPs**: `/mcp/all`

### Batch Importing Existing MCPs

Open **MCP List → Batch Import** in the console and paste any standard `mcpServers` JSON block:

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/workspace"]
    },
    "custom-remote": {
      "type": "http",
      "url": "<your-remote-mcp-endpoint>"
    }
  }
}
```

### Web AI / Remote MCP &amp; Direct HTTP API

- **Web AI / Remote Clients**: Enable a **Cloudflare Quick Tunnel**, **Cloudflare Named Tunnel**, or **Custom Ingress** in **Connection Settings**, then copy the generated endpoint URL from the console.
- **Direct HTTP Tool Invocation**: Call `POST /api/tools/call` on the local console port (`127.0.0.1:8899`) with a JSON body (`{"endpointId": "files", "tool": "fs_list", "arguments": {"path": "."}}`). See [Control HTTP &amp; WebSocket API](docs/en/control-api.md) for the full schema.

## Remote Deployment &amp; Editing Remote Projects

MCP Center is not limited to your laptop — you can deploy it directly on a **remote Linux server, cloud VM, staging box, or Docker host** to let your local IDE (Cursor, Claude Desktop, Windsurf) or Web AI safely inspect, edit, build, test, and commit **remote projects** without copying code back and forth:

- **Mount Remote Repositories Directly**: Point `MCP_CENTER_WORKSPACE` (or the Docker `/workspace` volume) to `/srv/projects` or specific remote repositories. Built-in `files`, `git`, and `shell` MCPs execute natively on the remote machine with zero sync lag.
- **Scoped Project Isolation**: Create separate **Groups** per project or environment (e.g., `/mcp/frontend`, `/mcp/ops-readonly`), assign distinct directory roots (`rw` vs `ro`), and enable isolated per-group `channel` tokens so each client only sees authorized repositories and tools.
- **Flexible Secure Access Patterns**:
  1. **SSH Port Forwarding (Zero Public Exposure — Recommended)**: Keep `MCP_CENTER_UI_HOST=127.0.0.1` on the remote host and forward ports over SSH (`ssh -L 8899:127.0.0.1:8899 user@remote-server`), then connect locally to `127.0.0.1:8899`.
  2. **Private Overlay Network (Tailscale / WireGuard / LAN)**: Bind `MCP_CENTER_UI_HOST=0.0.0.0` and allowlist your private host/IP via `MCP_CENTER_ALLOWED_HOSTS` and `MCP_CENTER_ALLOWED_ORIGINS`.
  3. **Cloudflare Tunnel / Reverse Proxy (Web AI &amp; Mobile Access)**: Use built-in Cloudflare Quick/Named Tunnels or Nginx/Caddy with TLS + authentication, paired with `ask` approval rules for all write, shell, and `git push` operations.

## Multi-Node &amp; Shared Relay Setup

When running multiple `mcp-center` instances across different machines, they can share a single standalone relay (`apps/worker`) with per-node `channel` isolation and cross-machine HTTP/file forwarding:

1. **Start the shared relay** (hub host or VPS):
   ```bash
   docker compose --profile relay up -d
   ```
   By default it listens on host port `8788` (override with `MCP_CENTER_STANDALONE_RELAY_PORT`; bind host via `MCP_CENTER_BIND_HOST`). Pass `RELAY_DAEMON_SECRET` when running `apps/worker` (or in your container environment) to require a shared secret on daemon WebSocket upgrades, and place a TLS reverse proxy or Cloudflare Tunnel in front for internet access.
2. **Connect each `mcp-center` node**:
   - Export the same `RELAY_DAEMON_SECRET` on every node that registers with the shared relay.
   - In the console under **Connection Settings → Relay & Tunnel**, change **Relay URL** (`relayUrl`) to the shared relay origin (`<relay-origin>`), keep auto-connect enabled, and save.
3. **Keep each node's `channel` unique**: Each machine uses its own channel identifier (8–64 chars: letters, digits, `_`, `-`) so multiple nodes share one relay without colliding.
4. **Route MCP and file requests via `/c/<channel>/...`**:
   - **MCP endpoint**: `<relay-origin>/c/<channel>/mcp/<endpointId>` (e.g. `/mcp/all`, `/mcp/files`)
   - **Signed file downloads (supports `Range` 206)**: `<relay-origin>/c/<channel>/files/<id>`
   - **File upload & metadata API**: `<relay-origin>/c/<channel>/api/v1/files` (`POST` upload / `GET` metadata)

> When exposed publicly, `channel` only handles tunnel routing—configure API Keys or OAuth 2.1 in each node's **Connect & API → Credentials & Auth** tab for client authentication.

## Privacy &amp; Security

MCP Center is designed around **local-first data sovereignty** and **defense-in-depth** so your source code, credentials, and execution environment stay under your control:

### Data Privacy &amp; Sovereignty

- **100% Self-Hosted, Zero Telemetry**: All configuration, tool definitions, audit logs, and command history stay on your own machine or server (`~/.mcp-center/` or `/data/mcp-center`). MCP Center never phones home, collects analytics, or routes traffic through third-party SaaS servers unless you explicitly enable a tunnel or external relay.
- **Restricted File Permissions**: Configuration (`config.json`) and runtime metadata (`runtime.json`) are created with owner-only permissions (`0600` on files, `0700` on directories) to protect channel tokens and upstream environment variables.
- **Minimal Exposure Surface**: Only the tools and paths you explicitly authorize are exposed to AI models; you can keep sensitive repositories `ro` (read-only) or completely outside authorized workspace roots.

### Defense-in-Depth &amp; Policy Guard

Every tool invocation passes through the `PluginHost` pipeline before reaching any upstream MCP:

1. **Symlink-Safe Directory Sandboxing**: All file paths are canonicalized with realpath resolution; symlink escapes and paths outside configured `rw` / `ro` roots are blocked or escalated to `ask`. Deletions use trash-safe handling rather than unrecoverable wipes.
2. **Command &amp; Tool-Level Rules (`allow` / `ask` / `deny`)**: Regex rules for shell commands (such as blocking destructive `rm -rf` or `git push --force` to `main`) plus fine-grained `mcpId` / `tool` rules are evaluated across plugins, with the highest-severity decision always winning.
3. **Human-in-the-Loop Approvals**: Any `ask` decision suspends the tool call in the real-time approval queue until you explicitly approve or deny it in the console/desktop app (with optional alert sound and automatic timeout cancellation).
4. **Local API &amp; Relay Hardening**: The control server binds to `127.0.0.1` by default, enforces strict `Host` / `Origin` checks against DNS rebinding, requires `x-mcp-center: 1` on state-mutating requests (CSRF protection), isolates relay rooms by secret `channel` tokens with instant rotation, and protects local daemon WebSocket upgrades with a shared secret. Note that the console has **no built-in user login** — when exposing it beyond localhost, always place SSH port forwarding, VPN/Tailscale, Cloudflare Access, or reverse-proxy authentication in front of it.
5. **Full Auditability &amp; Retention**: Every tool call, matched rule, approval outcome, duration, and shell execution is logged to daily structured JSON files (`~/.mcp-center/logs/` &amp; `commands/`) with automatic 30-day retention pruning and export support. See [SECURITY.md](SECURITY.md) for vulnerability reporting.

## Monorepo Structure

Dependencies flow strictly in one direction: `shared → plugin-sdk → mcp-kit → core → apps/server`, while `packages/client` and `packages/ui` depend only on `shared` (`ui → client → shared`). `core` never imports concrete MCP toolsets or plugins — assembly happens solely in `apps/server/src/app.ts`.

### External Primary Entrypoints (4)

| Package           | Name                        | Responsibility                                                                                                                                                                    |
| ----------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server`     | `@iss-ai/mcp-center`        | Main process (`mcp-center` CLI) &amp; programmatic library (`startMcpCenter`): stdio MCP, Streamable HTTP exits, relay client, Control API, static UI, tunnel manager.            |
| `packages/sdk`    | `@iss-ai/mcp-center-sdk`    | Outermost full-capability extension facade (`createMcpCenter`, custom MCPs, plugins, persistence stores, in-process domain APIs, plus `/client` subpath).                         |
| `packages/ui`     | `@iss-ai/mcp-center-ui`     | Self-contained embeddable Vue 3 + UnoCSS + Reka UI console library (`McpConsole`, `McpCenterProvider`, 16 lazy-loaded languages, custom i18n/storage/transport adapters, themes). |
| `packages/client` | `@iss-ai/mcp-center-client` | Lightweight browser &amp; Node.js HTTP/WebSocket client for Control API (`/api/*`), `/ws` events, and Open API (`/api/v1/*`). Depends only on `shared`.                           |

### Internal &amp; Advanced Modules (11)

| Package                | Name                                     | Responsibility                                                                                                                                                                                                                                                                      |
| ---------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`      | `@iss-ai/mcp-center-shared`              | Pure TypeScript types, control DTOs, constants, and helpers (`config`, `endpoint`, `registry`, `policy`, `tool-name`, `path`). Node.js-only helpers are isolated under `@iss-ai/mcp-center-shared/node`.                                                                            |
| `packages/plugin-sdk`  | `@iss-ai/mcp-center-plugin-sdk`          | Plugin contract (`CenterPlugin`, `PluginHost`, `CallContext`, `GuardContext`).                                                                                                                                                                                                      |
| `packages/mcp-kit`     | `@iss-ai/mcp-center-mcp-kit`             | Toolkit scaffolding (`McpPackage`, `adaptToolMap` adapter, unified registration, guard &amp; path helpers).                                                                                                                                                                         |
| `packages/core`        | `@iss-ai/mcp-center-core`                | Core engine: registry, discovery, gateway, endpoint views, policy pipeline, approval queue, audit &amp; command history, pluggable `ConfigStore`, config v4 migration, diagnostic tools.                                                                                            |
| `mcps/files`           | `@iss-ai/mcp-center-mcp-files`           | Built-in Files toolset (13 tools): `fs_list`, `fs_tree`, `fs_stat`, `fs_find`, `fs_search`, `fs_read`, `fs_write`, `fs_append`, `fs_edit`, `fs_mkdir`, `fs_move`, `fs_copy`, `fs_delete`.                                                                                           |
| `mcps/git`             | `@iss-ai/mcp-center-mcp-git`             | Built-in Git toolset (18 tools): `git_status`, `git_diff`, `git_log`, `git_show`, `git_blame`, `git_remote`, `git_branch`, `git_branch_delete`, `git_add`, `git_restore`, `git_reset`, `git_checkout`, `git_merge`, `git_stash`, `git_commit`, `git_fetch`, `git_pull`, `git_push`. |
| `mcps/shell`           | `@iss-ai/mcp-center-mcp-shell`           | Built-in Shell toolset (6 tools): `sh_which`, `sh_run`, `sh_job_list`, `sh_job_output`, `sh_job_wait`, `sh_job_kill`.                                                                                                                                                               |
| `plugins/policy-guard` | `@iss-ai/mcp-center-plugin-policy-guard` | Security policy plugin: directory roots, regex command rules, MCP/tool rules, and explainable dry-run evaluation.                                                                                                                                                                   |
| `apps/worker`          | `@iss-ai/mcp-center-worker`              | Lightweight relay server routing HTTP JSON-RPC over outbound WebSocket rooms by `channel`.                                                                                                                                                                                          |
| `apps/web`             | `@iss-ai/mcp-center-web`                 | Private standalone Vite shell consuming `@iss-ai/mcp-center-ui` to build static console assets for server &amp; Electron.                                                                                                                                                           |
| `apps/electron`        | `@iss-ai/mcp-center-electron`            | Private cross-platform Electron desktop shell managing local server/relay lifecycle and native dialogs.                                                                                                                                                                             |

## CLI &amp; Scripts

| Command                                         | Description                                                           |
| ----------------------------------------------- | --------------------------------------------------------------------- |
| `pnpm run dev`                                  | Start local relay + center server + Vite dev console                  |
| `pnpm run dev:electron`                         | Start Electron desktop app in dev mode                                |
| `pnpm run build`                                | Build all 15 workspace packages in topological order                  |
| `pnpm run build:electron`                       | Full workspace build + stage Electron bundle resources                |
| `pnpm run dist:mac` / `dist:win` / `dist:linux` | Build &amp; package desktop installers for macOS / Windows / Linux    |
| `pnpm run check`                                | Full gate: Prettier check + ESLint + build + typecheck + Vitest       |
| `pnpm test` / `pnpm run test:e2e:auto`          | Unit tests / self-contained end-to-end integration tests              |
| `pnpm run tunnel`                               | Start Cloudflare Tunnel from CLI and register public ingress          |
| `pnpm run release` / `pnpm run release:dry`     | Bump version, sync workspace versions, update `CHANGELOG.md`, and tag |

## Documentation

| Document                                                        | Description                                                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [Architecture &amp; Extension Guide](docs/en/architecture.md)   | Layered architecture, 15-package boundaries, design decisions, and extension points               |
| [System Design](docs/en/system-design.md)                       | Runtime model, v4 config schema, discovery, endpoints, gateway, pipeline, transports, persistence |
| [Control HTTP &amp; WebSocket API](docs/en/control-api.md)      | Complete REST &amp; `/ws` reference for the local console API                                     |
| [Plugins &amp; Policy Guard](docs/en/plugins.md)                | `CenterPlugin` SDK contract, `policy-guard` v2 rules, approvals, and custom plugin guide          |
| [Product Requirements (PRD)](docs/en/mcp-center.prd.md)         | Product positioning, use cases, capabilities, and roadmap                                         |
| [Development &amp; Release Conventions](docs/en/conventions.md) | ESLint/Prettier, Conventional Commits, `release-it`, and automated desktop CI/CD                  |

## Contributing

Contributions are welcome! Before opening a pull request, please run the full quality gate:

```bash
pnpm run format
pnpm run check
pnpm run test:e2e:auto
```

See [Development &amp; Release Conventions](docs/en/conventions.md) for commit message formatting (`Conventional Commits`) and release workflow details.

## Keywords

`mcp` · `model-context-protocol` · `mcp-server` · `mcp-gateway` · `mcp-hub` · `mcp-proxy` · `mcp-aggregator` · `claude-desktop` · `cursor` · `windsurf` · `cline` · `ai-agent` · `policy-guard` · `human-in-the-loop` · `cloudflare-tunnel` · `electron` · `typescript` · `vue3`
