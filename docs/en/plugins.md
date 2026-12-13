# Plugins & Policy Guard

All security interception in MCP Center is implemented via plugins. The core engine contains zero hardcoded policy rules; it only collects call context, enforces plugin decisions, queues approvals, and writes audit logs.

## Plugin Contract (`@iss-ai/mcp-center-plugin-sdk`)

```ts
import type { CenterPlugin } from '@iss-ai/mcp-center-plugin-sdk'

interface CenterPlugin<TConfig = unknown> {
  name: string
  description: string
  version: string
  defaults(ctx?: PluginDefaultsContext): TConfig
  normalize(raw: unknown, previous?: TConfig, ctx?: PluginNormalizeContext): TConfig
  describe(config: TConfig): string
  /** Unified interception hook for both built-in and external MCP calls. */
  intercept?(context: CallContext, config: TConfig): GuardResult | Promise<GuardResult>
  /** Explainable dry-run version sharing the exact same evaluation logic. */
  explain?(context: CallContext, config: TConfig): ExplainResult | Promise<ExplainResult>
  /** @deprecated Fallback hook when intercept is not implemented and operation is present. */
  authorize?(context: GuardContext, config: TConfig): GuardResult | Promise<GuardResult>
}
```

### Decision Merging & Fault Isolation

`PluginHost` invokes all registered plugins in order and merges decisions by strictest-wins precedence:

```text
deny  >  ask  >  allow
```

- Plugins without the relevant hook are skipped.
- Synchronous throws or rejected Promises are isolated as `deny` naming the faulty plugin so failures never fail open.
- Plugin names must be globally unique.

## `policy-guard` Configuration Reference (v2)

Plugin settings live under `config.plugins['policy-guard']`:

```jsonc
{
  "version": 2,
  "enabled": true,
  "defaultDecision": "ask", // Fallback for calls with local command/path details
  "rules": [
    {
      "id": "ask-git-push",
      "note": "Pushing modifies remote repository",
      "enabled": true,
      "match": {
        "command": "\\bgit\\s+push\\b" // Case-insensitive regex
      },
      "decision": "ask"
    },
    {
      "id": "deny-third-party-delete",
      "match": {
        "mcp": ["docs"],
        "tool": ["delete_*"] // Supports * and ? wildcards
      },
      "decision": "deny"
    },
    {
      "id": "shell-outside-ask",
      "match": {
        "mcp": ["shell"],
        "operation": ["execute"],
        "path": "outside" // inside | outside | readonly
      },
      "decision": "ask"
    }
  ],
  "roots": [{ "path": "/Users/me/project", "mode": "rw" }],
  "outsideRoots": "ask", // allow | ask | deny
  "enforceReadOnlyRoots": true
}
```

### Evaluation Pipeline

1. **Master Switch**: When `enabled: false`, the plugin enters high-risk "Allow All" mode and returns `allow` for every call (the console displays a red warning banner with a one-click restore button).
2. **Structural Check**: `execute` without a command or file operations without a target path return `deny`.
3. **Directory Boundaries**: Target paths are canonicalized via `realpath` (preventing symlink escapes). Paths inside authorized `roots` pass; writes/deletes in `ro` roots return `deny` when `enforceReadOnlyRoots` is true; paths outside all roots follow `outsideRoots`.
4. **Rule Matching**: Non-empty fields inside `match` are combined with logical AND. Among matching rules, the strictest decision wins; ties break by specificity (each explicit `mcp`, `tool`, `operation`, `command`, `path` adds 1 point) and then list order. An `allow` command containing shell control operators (`; | & < > \``, `$(`) is automatically escalated to `ask`.
5. **Fallback**: Calls carrying local details (command/path) fall back to `defaultDecision`; external MCPs without local details default to `allow`.

Two-phase execution: the gateway runs `pre` interception (`mcp`, `tool`, `arguments`), and built-in executors supply `operation`, `command`, and `targetPath` for `settle` interception. `Pipeline` merges both phases into a single decision and a single approval prompt.

### Console Capabilities

- **Preset Rule Packs**: One-click enable, complete, or remove curated rule bundles for common security scenarios.
- **Rules Grouped by MCP**: Automatically grouped by source with only supported `capabilities.guard` fields shown in the editor; `allow` rules collapse by default, and live hit counts (`/api/policy/stats`) display per group and rule.
- **Policy Simulator**: Calls `POST /api/policy/evaluate` to show step-by-step evaluation (structural check, directory boundaries, rule matching, and final decision).
- **Authorized Directories**: Managed centrally in **System Settings → Workspace & Authorized Directories** (with native folder picker in Electron), backed by a single source of truth in `plugins['policy-guard'].roots`.

## Human-in-the-Loop Approvals

When the final decision is `ask`:

1. An `ApprovalRequest` is created and pushed to the console over `/ws`.
2. A live approval card pops up in the bottom-right corner (with configurable chime in System Settings) and is also listed on the **Approvals** page.
3. The caller stays suspended until the user clicks **Allow Once** (resumes), clicks **Deny**, or hits `approvalTimeoutMs` (default 120s), returning `isError: true` with an audit record containing `approvalId`.

## Writing a Custom Plugin

```ts
// plugins/tool-blacklist/src/index.ts
import type { CenterPlugin } from '@iss-ai/mcp-center-plugin-sdk'

interface Config {
  enabled: boolean
  blocked: string[]
}

export const toolBlacklist: CenterPlugin<Config> = {
  name: 'tool-blacklist',
  description: 'Block tool calls by qualified tool name',
  version: '0.1.0',
  defaults: () => ({ enabled: true, blocked: [] }),
  normalize: (raw) => {
    const input = (raw ?? {}) as Partial<Config>
    return {
      enabled: input.enabled !== false,
      blocked: Array.isArray(input.blocked) ? input.blocked.filter((s): s is string => typeof s === 'string') : []
    }
  },
  describe: (cfg) => (cfg.enabled ? `Blocking ${cfg.blocked.length} tools` : 'Disabled'),
  intercept: (ctx, cfg) => {
    if (!cfg.enabled) return { decision: 'allow', reason: 'Plugin disabled' }
    return cfg.blocked.includes(ctx.qualifiedTool)
      ? { decision: 'deny', reason: `Tool ${ctx.qualifiedTool} is blocked`, ruleId: 'blacklist' }
      : { decision: 'allow', reason: 'Not in blacklist' }
  }
}
```

Register it in `new PluginHost([policyGuardPlugin, toolBlacklist])` inside `apps/server/src/index.ts` — no core or console modifications required.
