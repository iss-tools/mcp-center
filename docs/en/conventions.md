# Development, Commit & Release Conventions

Repository quality checks and release automation are standardized across the monorepo:

| Area                  | Tool                                                             | Config / Command                                 |
| --------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| Code formatting       | `prettier` (120 cols, no semi, single quotes, no trailing comma) | `prettier.config.mjs` / `pnpm run format`        |
| Static analysis       | `eslint` (flat config + TypeScript + Vue)                        | `eslint.config.mjs` / `pnpm run lint`            |
| Commit validation     | `commitlint` (Conventional Commits)                              | `commitlint.config.mjs` / `pnpm run lint:commit` |
| Git hooks             | `husky` (`pre-commit` / `commit-msg` / `pre-push`)               | `.husky/`                                        |
| Versioning & release  | `release-it` + `sync-version.mjs`                                | `.release-it.json` / `pnpm run release`          |
| Release gate          | `scripts/verify-release.mjs`                                     | `pnpm run verify:release`                        |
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
