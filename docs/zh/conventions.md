# 开发、提交与发布规范

仓库工程化检查与发版均基于成熟工具链统一配置：

| 关注点             | 工具                                                | 配置文件 / 命令                                  |
| ------------------ | --------------------------------------------------- | ------------------------------------------------ |
| 代码格式           | `prettier`（120 列、无分号、单引号、无尾逗号）      | `prettier.config.mjs` / `pnpm run format`        |
| 代码静态检查       | `eslint`（flat config + TypeScript + Vue）          | `eslint.config.mjs` / `pnpm run lint`            |
| 提交信息校验       | `commitlint`（Conventional Commits）                | `commitlint.config.mjs` / `pnpm run lint:commit` |
| 本地 Git 钩子      | `husky`（`pre-commit` / `commit-msg` / `pre-push`） | `.husky/`                                        |
| 版本同步与发版     | `release-it` + `sync-version.mjs`                   | `.release-it.json` / `pnpm run release`          |
| 发布一致性闸门     | `scripts/release/verify-release.mjs`                | `pnpm run verify:release`                        |
| 持续集成与自动发版 | GitHub Actions                                      | `.github/workflows/ci.yml` / `release.yml`       |

工作区目录统一在 `pnpm-workspace.yaml` 维护，`scripts/lib/workspaces.mjs` 负责动态解析供 `commitlint`、`sync:version` 与 `verify:release` 共享。

## 代码检查与格式化

分工原则：**ESLint 负责潜在缺陷，Prettier 负责排版风格**（通过 `eslint-config-prettier` 避免冲突）。

```bash
pnpm run format        # 格式化全仓
pnpm run format:check  # 检查格式
pnpm run lint          # 运行 ESLint
pnpm run lint:fix      # 自动修复可修复问题
pnpm run typecheck     # 拓扑构建 + 全包类型检查
pnpm test              # 运行 Vitest 单元测试
pnpm run check         # 全量闸门：format:check + lint + typecheck + test
```

## 提交信息规范

采用 Conventional Commits：

```text
<type>(<scope>): <subject>
```

- **允许的 `type`**：`feat`、`fix`、`perf`、`refactor`、`docs`、`style`、`test`、`build`、`ci`、`chore`、`revert`、`release`。
- **允许的 `scope`**：
  - 自动从 `pnpm-workspace.yaml` 解析的所有工作区目录名（如 `server`、`web`、`worker`、`electron`、`core`、`shared`、`plugin-sdk`、`mcp-kit`、`files`、`git`、`shell`、`policy-guard`）；
  - 仓库级固定 scope：`docs`、`scripts`、`deps`、`tooling`、`release`、`repo`。
  - 支持逗号分隔多 scope（如 `feat(core,web): 支持主题跟随系统`）；跨包提交可省略 scope。
- 标题不超过 120 字符，末尾不加句号；破坏性变更使用 `feat(server)!: ...` 或正文添加 `BREAKING CHANGE:`。

## 构建、打包与发版流程

### 本地一键构建与桌面端打包

```bash
pnpm run build            # 一键按依赖拓扑顺序构建全部 12 个工作区包
pnpm run build:electron   # 全量构建 + 生成 apps/electron/resources 打包资源
pnpm run dist:mac         # 打包 macOS 安装包（.dmg / .zip，arm64 + x64）
pnpm run dist:win         # 打包 Windows 安装包（NSIS .exe）
pnpm run dist:linux       # 打包 Linux 安装包（.AppImage / .deb）
```

### 发布新版本

```bash
pnpm run release:dry      # 演练检查与版本号计算（不改文件、不打 tag）
pnpm run release          # 交互式发布
```

`pnpm run release` 会依次执行：

1. `before:init` 运行 `pnpm run check`（格式化、lint、构建、类型检查、单测）；
2. 提升根 `package.json` 版本号；
3. `after:bump` 自动执行 `pnpm run sync:version`，将所有工作区包（含 `apps/electron`）同步至同一版本；
4. 自动生成 / 更新 `CHANGELOG.md`；
5. 提交 `chore(release): vX.Y.Z` 并创建附注 tag `vX.Y.Z`。

### 推送与自动发布（GitHub Actions）

- 推送 tag 前 `pre-push` 钩子自动执行 `pnpm run verify:release -- --tag vX.Y.Z`，校验 tag 格式、工作区版本一致性与 `CHANGELOG.md` 条目。
- 推送 `v*` tag 后，`.github/workflows/release.yml` 自动触发：
  1. `verify`：校验发布规范并运行 `pnpm run check`；
  2. `build-desktop`：在 `macos-latest`、`windows-latest`、`ubuntu-latest` 上并行构建桌面端安装包；
  3. `publish-release`：汇总全部平台产物（`.dmg` / `.zip` / `.exe` / `.AppImage` / `.deb` / `.blockmap` / `latest*.yml`），自动创建 GitHub Release 并上传附件。

## 目录、命名与架构边界规范

### 通用命名约定

| 类别                            | 规范                                                                       | 示例                                            |
| :------------------------------ | :------------------------------------------------------------------------- | :---------------------------------------------- |
| 普通 TS / MJS 模块              | `kebab-case`，单数优先                                                     | `server-manager.ts`、`relay-url.ts`、`api.ts`   |
| Vue 组件与页面                  | `PascalCase`；页面用 `*View.vue`，弹窗用 `*Modal.vue`，面板用 `*Panel.vue` | `McpView.vue`、`PolicyGuardPanel.vue`           |
| UI 基础组件（`components/ui/`） | 统一无前缀命名                                                             | `Button.vue`、`Select.vue`、`MultiSelect.vue`   |
| Vue Composables                 | `camelCase`，以 `use` 开头                                                 | `useCenter.ts`、`useI18n.ts`                    |
| 入口文件 `index.ts`             | 只做 `export` 转发，不堆叠业务实现                                         | `mcps/*/src/index.ts`、`plugins/*/src/index.ts` |
| 测试目录与命名                  | 全仓统一 `__tests__/`，文件名为 `<module>.test.ts`                         | `mcps/files/__tests__/fs.test.ts`               |
| 文件体量红线                    | 软上限 400 行、硬上限 600 行，超出按职责拆分子模块                         | `electron/src/{main,menus,strings}.ts`          |

### 工作区单向依赖边界（ESLint 强制校验）

```text
mcps/* (零内部依赖)  |  shared / plugin-sdk
        ↓
     mcp-kit (适配器 / 注册 / 授权封装)
        ↓
      core (注册中心 / 发现 / 网关 / 管道)   ←   plugins/* (仅依赖 plugin-sdk)
        ↓
apps/{server, web, worker, electron}
```

- `mcps/*` 禁止导入 `@iss-ai/mcp-center-mcp-kit`、`@iss-ai/mcp-center-core`、`@iss-ai/mcp-center-plugin-sdk`、`@modelcontextprotocol/sdk`。
- `plugins/*` 禁止导入 `@iss-ai/mcp-center-core`、`@iss-ai/mcp-center-mcp-kit`。
- 上述红线已在 `eslint.config.mjs` 中通过 `no-restricted-imports` 强制守护。

### `mcps/` 工具包标准文件清单

```text
mcps/<name>/
├── package.json          # 仅依赖 zod 及该领域纯工具库
├── tsconfig.json         # 继承 ../../tsconfig.base.json
├── src/
│   ├── types.ts          # （按需）Context、入参/返回值与领域记录类型（纯类型）
│   ├── helpers.ts        # （按需）跨 action 复用的内部纯算法/底层辅助
│   ├── actions.ts        # 纯函数实现（返回普通值，失败抛 Error，不含 zod/MCP 逻辑）
│   ├── schema.ts         # 单工具 *Schema、toolsSchema 数组、toolMap 映射表
│   └── index.ts          # 统一出口：转发 types / actions / schema
└── __tests__/
    └── *.test.ts         # 纯函数与 schema/map 单元测试
```

- 工具名使用 `<prefix>_<verb>`（如 `fs_read`、`git_status`、`sh_run`），实现函数使用对应驼峰名（`fsRead`、`gitStatus`、`shRun`）。
- `src/schema.ts` 统一导出单工具 `<fn>Schema`、领域数组 `<domain>ToolsSchema` 与映射 `<domain>ToolMap`，并同时提供通用别名 `toolsSchema`、`toolMap`。
