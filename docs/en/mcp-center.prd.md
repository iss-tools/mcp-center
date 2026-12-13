# MCP Center Product Requirements Document (PRD)

## 1. Product Positioning

**MCP Center = Local-first Model Context Protocol (MCP) registry, aggregator gateway, and policy guard.**

In one sentence: register local and remote MCP servers once, bundle them into clean endpoints for desktop IDEs, web AI clients, and custom agents, and enforce centralized permissions, manual approvals, and audit logging across every tool call.

## 2. Problems & Solutions

| Traditional Setup                                                       | MCP Center Approach                                                                    |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Duplicated MCP configs per desktop IDE; web AI cannot spawn local stdio | Register once; expose via stdio, local HTTP, relay, and public tunnels simultaneously  |
| Tool name collisions and broad, uncontrolled exposure surfaces          | Automatic flat per-MCP `/mcp/<id>` exits + prefixed `<mcpId>__<tool>` groups & secrets |
| Coarse or missing guardrails for local files and shell commands         | Pluggable `policy-guard` (directory roots, command regex, tool rules) + live approvals |
| Opaque tool execution with no audit trail                               | Daily JSON audit logs and shell command history with search & JSON export              |
| CLI-only management with steep setup friction                           | 16-language Web Console + native macOS / Windows / Linux Electron desktop app          |

## 3. Target Users & Use Cases

- **Multi-Client Developers**: Using Claude Desktop, Cursor, Windsurf, web AI, and custom scripts who want one shared MCP registry.
- **Security-Conscious Local AI Users**: Wanting AI to read/edit files, use Git, and run commands while gating destructive commands and out-of-root accesses behind explicit rules and confirmations.
- **Team / Internal Integrations**: Exposing scoped subsets of MCP tools via groups with isolated per-group channel secrets.

## 4. Feature Matrix (Current)

### Registry & Discovery

- Supports `builtin` (`files`, `git`, `shell`, `center`), `stdio`, `http` (Streamable HTTP), and `sse` servers.
- Transactional batch import from standard `mcpServers` / `servers` / single-object / array JSON snippets.
- Live `notifications/tools/list_changed` hot updates and background `resources` / `prompts` capability probing.

### Endpoints, Groups & Transports

- Automatic per-MCP `/mcp/<id>` endpoints plus custom groups supporting `sources: '*'`, tool allow/deny filters, and dedicated per-group channel secrets.
- Concurrent `stdio` (with `--no-control` config hot-sync), local Streamable HTTP, local relay (`apps/worker`), and public ingress (Cloudflare quick/named tunnels or custom reverse proxies).

### Policy, Approvals & Auditing

- Unified two-phase plugin pipeline, `policy-guard` v2 rules, preset rule packs, policy simulator, rule hit stats, and high-risk "Allow All" alerts.
- Real-time approval queue, console notification popups, and configurable approval chime.
- Daily JSON audit logs and shell command history with automatic 30-day retention pruning.

### Web Console & Desktop App

- 9 views: Overview, MCP Servers, Groups, Tool Debug, Plugins, Approvals, Execution Logs, Connection Settings, and System Settings.
- 16 UI languages (auto-detecting browser/system locale by default) + System / Light / Dark themes.
- Cross-platform Electron desktop app with managed local server/relay, native directory picker, and automated multi-platform releases.

## 5. Non-Goals

- **No public MCP marketplace or cloud SaaS hosting**: Governs only user-registered MCP servers.
- **No multi-tenant account system**: Single-user local tool; console binds strictly to `127.0.0.1`.
- **No complex workflow orchestration or response caching**: Focused on discovery, routing, policy enforcement, and observability.

## 6. Roadmap

1. **Approval Decision Memory**: Promote a one-time allow/deny decision into a persistent policy rule directly from the approval popup.
2. **Argument-Level Rules**: Extend policy matching to JSON argument fields and time windows.
3. **Multi-Workspace Profiles**: Switch between project-specific workspaces and policy sets.
4. **Lightweight Observability**: Call frequency, error rate, and latency trend views per MCP and tool.
