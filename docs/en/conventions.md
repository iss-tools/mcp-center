# Development, Commit & Release Conventions

Repository quality checks and release automation are standardized across the monorepo:

| Area                  | Tool                                                             | Config / Command                                 |
| --------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| Code formatting       | `prettier` (120 cols, no semi, single quotes, no trailing comma) | `prettier.config.mjs` / `pnpm run format`        |
| Static analysis       | `eslint` (flat config + TypeScript + Vue)                        | `eslint.config.mjs` / `pnpm run lint`            |
| Commit validation     | `commitlint` (Conventional Commits)                              | `commitlint.config.mjs` / `pnpm run lint:commit` |
| Git hooks             | `husky` (`pre-commit` / `commit-msg` / `pre-push`)               | `.husky/`                                        |
| Versioning & release  | `release-it` + `sync-version.mjs`                                | `.release-it.json` / `pnpm run release`          |
| Release gate          | `scripts/release/verify-release.mjs`                             | `pnpm run verify:release`                        |
| CI & automated builds | GitHub Actions                                                   | `.github/workflows/ci.yml` / `release.yml`       |

Workspace packages are declared centrally in `pnpm-workspace.yaml` and dynamically resolved via `scripts/lib/workspaces.mjs` for `commitlint`, `sync:version`, and `verify:release`.

## Linting, Formatting & Verification

Principle: **ESLint catches code defects; Prettier handles formatting** (using `eslint-config-prettier` to prevent conflicts).

```bash
pnpm run format        # Format entire repository
pnpm run format:check  # Verify formatting
pnpm run lint          # Run ESLint
pnpm run lint:fix      # Auto-fix lint issues
pnpm run typecheck     # Topological build + full typecheck
pnpm test              # Run Vitest unit tests
pnpm run check         # Full gate: format:check + lint + typecheck + test
```

## Commit Message Convention

Follow Conventional Commits:

```text
<type>(<scope>): <subject>
```

- **Allowed `type`s**: `feat`, `fix`, `perf`, `refactor`, `docs`, `style`, `test`, `build`, `ci`, `chore`, `revert`, `release`.
- **Allowed `scope`s**:
  - Any workspace directory name resolved from `pnpm-workspace.yaml` (`server`, `web`, `worker`, `electron`, `core`, `shared`, `plugin-sdk`, `mcp-kit`, `files`, `git`, `shell`, `policy-guard`);
  - Repository scopes: `docs`, `scripts`, `deps`, `tooling`, `release`, `repo`.
  - Multiple comma-separated scopes are supported (e.g. `feat(core,web): add system theme mode`); cross-cutting changes may omit scope.
- Keep headers under 120 characters with no trailing period; mark breaking changes with `!` or a `BREAKING CHANGE:` footer.

## Build, Packaging & Release Workflow

### Local Build & Desktop Installers

```bash
pnpm run build            # Build all 12 workspace packages in topological order
pnpm run build:electron   # Full build + stage apps/electron/resources
pnpm run dist:mac         # Package macOS installers (.dmg / .zip, arm64 + x64)
pnpm run dist:win         # Package Windows installer (NSIS .exe)
pnpm run dist:linux       # Package Linux installers (.AppImage / .deb)
```

### Cutting a Release

```bash
pnpm run release:dry      # Dry run checks and version calculation (no writes or tags)
pnpm run release          # Interactive release
```

`pnpm run release` runs:

1. `before:init`: `pnpm run check` (format, lint, build, typecheck, unit tests);
2. Bumps root `package.json` version;
3. `after:bump`: `pnpm run sync:version` to synchronize all workspace packages (including `apps/electron`);
4. Generates/updates `CHANGELOG.md`;
5. Commits `chore(release): vX.Y.Z` and creates annotated tag `vX.Y.Z`.

### Pushing & Automated GitHub Releases

- Before pushing tags, the `pre-push` hook runs `pnpm run verify:release -- --tag vX.Y.Z` to verify tag format, workspace version alignment, and `CHANGELOG.md` entries.
- Pushing a `v*` tag triggers `.github/workflows/release.yml`:
  1. `verify`: validates release conventions and runs `pnpm run check`;
  2. `build-desktop`: builds desktop installers in parallel on `macos-latest`, `windows-latest`, and `ubuntu-latest`;
  3. `publish-release`: collects all platform artifacts (`.dmg`, `.zip`, `.exe`, `.AppImage`, `.deb`, `.blockmap`, `latest*.yml`) and publishes a GitHub Release with all assets attached.

## Directory, Naming & Architecture Boundary Conventions

### General Naming Conventions

| Category                         | Convention                                                                       | Examples                                        |
| :------------------------------- | :------------------------------------------------------------------------------- | :---------------------------------------------- |
| Standard TS / MJS modules        | `kebab-case`, singular preferred                                                 | `server-manager.ts`, `relay-url.ts`, `api.ts`   |
| Vue components & views           | `PascalCase`; views `*View.vue`, modals `*Modal.vue`, panels `*Panel.vue`        | `McpView.vue`, `PolicyGuardPanel.vue`           |
| UI primitives (`components/ui/`) | Prefix-free names                                                                | `Button.vue`, `Select.vue`, `MultiSelect.vue`   |
| Vue composables                  | `camelCase`, prefixed with `use`                                                 | `useCenter.ts`, `useI18n.ts`                    |
| Barrel entrypoints (`index.ts`)  | Re-exports only, no business logic                                               | `mcps/*/src/index.ts`, `plugins/*/src/index.ts` |
| Test directories & filenames     | `__tests__/` across all workspaces, named `<module>.test.ts`                     | `mcps/files/__tests__/fs.test.ts`               |
| File size threshold              | Soft cap 400 lines, hard cap 600 lines; split by responsibility beyond threshold | `electron/src/{main,menus,strings}.ts`          |

### One-Way Workspace Dependency Boundaries (Enforced by ESLint)

```text
mcps/* (zero internal deps)  |  shared / plugin-sdk
        ↓
     mcp-kit (adapters / registration / guard helpers)
        ↓
      core (registry / discovery / gateway / pipeline)   ←   plugins/* (plugin-sdk only)
        ↓
apps/{server, web, worker, electron}
```

- `mcps/*` must not import `@iss-ai/mcp-center-mcp-kit`, `@iss-ai/mcp-center-core`, `@iss-ai/mcp-center-plugin-sdk`, or `@modelcontextprotocol/sdk`.
- `plugins/*` must not import `@iss-ai/mcp-center-core` or `@iss-ai/mcp-center-mcp-kit`.
- These boundaries are enforced via `no-restricted-imports` in `eslint.config.mjs`.

### Standard File Layout for `mcps/` Packages

```text
mcps/<name>/
├── package.json          # Depends only on zod and domain-pure libraries
├── tsconfig.json         # Extends ../../tsconfig.base.json
├── src/
│   ├── types.ts          # (Optional) Context, input/output, and domain record types (type-only)
│   ├── helpers.ts        # (Optional) Internal pure algorithms/helpers shared across actions
│   ├── actions.ts        # Pure action functions (return plain values, throw Error; no zod/MCP)
│   ├── schema.ts         # Per-tool *Schema, toolsSchema array, toolMap record
│   └── index.ts          # Unified barrel: re-exports types / actions / schema
└── __tests__/
    └── *.test.ts         # Unit tests for pure actions and schema/map
```

- Tool names follow `<prefix>_<verb>` (e.g., `fs_read`, `git_status`, `sh_run`), with matching camelCase action functions (`fsRead`, `gitStatus`, `shRun`).
- `src/schema.ts` exports per-tool `<fn>Schema`, domain array `<domain>ToolsSchema`, and map `<domain>ToolMap`, alongside the generic aliases `toolsSchema` and `toolMap`.
