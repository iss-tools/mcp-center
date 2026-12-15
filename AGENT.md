# AGENT.md

本文件面向在本仓库执行开发、重构、调试与测试任务的 AI Agent，提供项目结构、架构边界、开发约定与验证闸门。开始修改代码前请先通读本文件。

## 1. 项目概览与技术栈

**MCP Center** 是本机优先的 Model Context Protocol (MCP) 注册发现中心、聚合网关与零信任权限守卫。

- **运行环境**：Node.js `>= 20.19`、pnpm `9.x`（`packageManager: pnpm@9.12.3`，全仓 ESM）
- **核心技术**：TypeScript 5.7、Vue 3 + Vite + shadcn-vue + UnoCSS + Reka UI、Electron 35、Vitest 3、ESLint 10（flat config）+ Prettier 3

## 2. 工作区结构与职责（14 个包 + `scripts/`）

```text
apps/
├── server/          # 主进程与编程入口（@iss-ai/mcp-center，CLI: mcp-center）：stdio / HTTP 出口 / 中继客户端 / 控制台 API / 隧道托管 / 唯一装配点
├── web/             # 私有独立控制台薄壳（消费 @iss-ai/mcp-center-ui，为 server/electron 提供静态产物）
├── worker/          # 轻量中继服务：按 channel 维护出站 WebSocket 房间并转发 JSON-RPC
└── electron/        # Electron 桌面端壳：托管本地 server/worker、原生目录选择、多平台打包

packages/
├── shared/          # 纯类型、常量、纯函数（零运行时依赖；server 与 sdk/ui 共同复用）
├── plugin-sdk/      # 插件契约（CenterPlugin / PluginHost / GuardContext / CallContext）
├── mcp-kit/         # 工具集适配脚手架（McpPackage / adaptToolMap / registerTools / authorizePath / realPathFor）
├── core/            # 核心引擎（Registry / Discovery / Gateway / Endpoint / Pipeline / Approvals / Audit / Runtime / ConfigStore / AuditStore / CommandStore）
├── sdk/             # 最外层全能力扩展门面 SDK（@iss-ai/mcp-center-sdk；createMcpCenter 链式扩展自定义 MCP/插件/持久化 Store、进程内领域操作与 /client 远程客户端）
└── ui/              # 自包含可嵌入 Vue 3 控制台组件库（@iss-ai/mcp-center-ui；不依赖 sdk，16 语言、浅/深/跟随系统主题、UnoCSS preset、自定义异步存储/传输与 i18n 覆写）

mcps/                # 内置工具集（纯函数 + Zod schema + toolMap，仅依赖 zod）
├── files/           # fs_list / fs_read / fs_write / fs_edit / fs_delete 等 13 个工具
├── git/             # git_status / git_diff / git_log / git_branch / git_commit 等 18 个工具
└── shell/           # sh_run / sh_job_list / sh_job_output 等 6 个工具

plugins/
└── policy-guard/    # 策略插件：目录边界、命令正则、MCP/工具规则与可解释试算（explain）

scripts/
├── dev.mjs          # 本地开发一键拉起 worker + server + web
├── tunnel/          # Cloudflare 隧道 CLI（index.mjs / prompt.mjs / daemon.mjs）
├── e2e/             # 端到端测试（run.mjs / auto.mjs / fixtures/）
├── release/         # 发版脚本（sync-version.mjs / sync-metadata.mjs / verify-release.mjs / pack-smoke.mjs）
├── lib/             # 工作区解析（workspaces.mjs，供 commitlint 与 release 共享）
└── __tests__/       # 脚本单元测试
```

## 3. 架构硬边界（ESLint 强制守护）

依赖方向严格单向：

```text
mcps/* (仅依赖 zod)    |    packages/shared    |    packages/plugin-sdk
         ↓                                                    ↓
  apps/server/src/builtin-mcps.ts ← packages/mcp-kit    plugins/* (仅依赖 plugin-sdk)
                                          ↓                   ↓
                                    packages/core             │
                                          ↓                   │
                                     apps/server ←────────────┘
```

- **`mcps/*` 禁止导入**：`@iss-ai/mcp-center-mcp-kit`、`@iss-ai/mcp-center-core`、`@iss-ai/mcp-center-plugin-sdk`、`@modelcontextprotocol/sdk`。
- **`plugins/*` 禁止导入**：`@iss-ai/mcp-center-core`、`@iss-ai/mcp-center-mcp-kit`。
- **`packages/core` 不认识具体实现**：只依赖 `McpPackage` 与 `CenterPlugin` 契约，唯一装配点在 `apps/server/src/app.ts` 和 `apps/server/src/builtin-mcps.ts`（`apps/server/src/index.ts` 为纯编程 API 出口，`apps/server/src/cli.ts` 为 CLI 入口）。
- **`packages/ui`、`apps/web` 与 `apps/electron` 不导入任何后端运行时源码**：`packages/ui/src/types.ts` 仅从 `@iss-ai/mcp-center-shared` 做 `import type` 复用领域类型，切勿在前端重复定义 `shared` 中已有的类型。

## 4. 常见开发任务修改路径

| 任务类型                      | 修改入口与注意事项                                                                                                                                                                                                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **新增/修改内置 MCP 工具**    | 1. 在 `mcps/<domain>/src/` 按 `types.ts` / `helpers.ts` / `actions.ts` / `schema.ts` / `index.ts` 实现纯函数与 schema<br>2. 在 `apps/server/src/builtin-mcps.ts` 的 `adaptToolMap()` 中配置上下文与 `beforeExecute` 授权<br>3. 在 `mcps/<domain>/__tests__/` 补充单元测试                                   |
| **新增/修改策略规则或插件**   | 1. 在 `plugins/policy-guard/src/{types,engine,index}.ts` 实现规则逻辑与 `explain` 步骤<br>2. 如涉及前端预设或配置 UI，同步更新 `packages/ui/src/lib/policy-presets.ts` 与 `packages/ui/src/views/plugins/`                                                                                                  |
| **新增/修改控制台 API**       | 1. 在 `apps/server/src/console/routes/` 对应路由文件实现处理逻辑<br>2. 前端在 `packages/ui/src/lib/api.ts` 与 `packages/ui/src/composables/useCenter.ts` 对接<br>3. 同步更新 `docs/{zh,en}/control-api.md`                                                                                                  |
| **修改 Web 控制台 UI / 文案** | 1. 页面放 `packages/ui/src/views/*View.vue`，弹窗/子模块拆到 `packages/ui/src/components/` 或同目录子组件<br>2. **任何新增或修改的 i18n key 必须同步补齐全部 16 种语言**（`packages/ui/src/i18n/{zh-CN,en}.ts` 及 `langs/*.ts`），`packages/ui/__tests__/i18n.test.ts` 会严格校验 100% 词条覆盖与占位符一致 |
| **修改核心运行时/配置**       | 1. 领域类型与纯函数放 `packages/shared/src/`<br>2. 运行时状态与编排放 `packages/core/src/`（大逻辑拆子模块，避免膨胀 `runtime.ts`）<br>3. 配置字段变更须保持 `packages/core/src/config/index.ts` 向后兼容                                                                                                   |

## 5. 代码风格、命名与体量规范

- **格式化**：Prettier 统一管理（120 列、无分号、单引号、无尾逗号）；ESLint 只管正确性与架构边界。
- **文件命名**：
  - 普通 `.ts` / `.mjs` 模块：`kebab-case`（如 `server-manager.ts`、`mcp-status.ts`）。
  - Vue 组件：`PascalCase`；页面 `*View.vue`，弹窗 `*Modal.vue`，面板 `*Panel.vue`；`components/ui/` 下基础组件无 `Ui` 前缀（`Button.vue`、`Select.vue`、`MultiSelect.vue`）。
  - Vue Composables：`camelCase` 且以 `use` 开头（如 `useCenter.ts`）。
  - 入口文件 `index.ts`：只做 `export` 转发，不堆叠业务实现。
- **测试目录**：全仓统一放在包根下的 `__tests__/` 目录（`*.test.ts`，`scripts/__tests__/*.test.mjs`），不要新建 `test/` 目录。
- **文件体量红线**：单文件软上限 400 行、硬上限 600 行；新增或修改导致超过 600 行时应按职责拆分。
- **`mcps/<name>/` 标准结构**：
  - `types.ts`（按需）：纯类型定义
  - `helpers.ts`（按需）：内部纯辅助函数
  - `actions.ts`：纯函数实现（返回普通值，失败抛 `Error`，不含 Zod/MCP 协议逻辑）
  - `schema.ts`：单工具 `*Schema`、`<domain>ToolsSchema` / `toolsSchema`、`<domain>ToolMap` / `toolMap`
  - `index.ts`：仅做统一导出转发
  - 工具名采用 `<prefix>_<verb>`（如 `fs_read`），实现函数采用对应小驼峰（`fsRead`）。

## 6. 安全与运行时不变量（不可破坏）

1. **路径授权与防符号链接逃逸**：所有文件/目录读写必须经由 `realPathFor` / `authorizePath` 规范化真实路径后再执行；`fs_delete` 符号链接时只校验父目录并删除链接本身；普通文件删除默认走 `moveToTrashAsync` 回收站机制。
2. **两段式拦截管线**：`packages/core/src/pipeline/` 通过 `AsyncLocalStorage` 合并网关 `pre` 阶段与内置工具 `settle` 阶段判定，确保同一调用即使触发 `ask` 也只弹出一次审批。
3. **控制面安全闸门**：控制台默认仅绑定 `127.0.0.1`，写请求（`POST`/`PUT`/`DELETE`）必须校验 `x-mcp-center: 1` 请求头；`PUT /api/config` 禁止直接接受 `servers` 与 `endpoints` 字段。
4. **敏感文件权限**：`config.json` 与 `runtime.json` 必须原子写入（临时文件 + rename）并保持 `0600` 权限，配置目录保持 `0700`。

## 7. 常用命令与提交前必跑检查

```bash
# 开发与构建
pnpm run dev                 # 同时启动 worker + server + web
pnpm run build               # 按拓扑顺序构建全部 15 个工作区包
pnpm run dev:electron        # 启动 Electron 桌面端开发模式

# 质量闸门（提交前必须通过）
pnpm run format              # Prettier 自动格式化
pnpm run format:check        # 格式校验
pnpm run lint                # ESLint（含跨包依赖边界检查）
pnpm run typecheck           # 全量构建 + vue-tsc / tsc 类型检查
pnpm test                    # 运行全部 Vitest 单元测试
pnpm run check               # 一键执行 format:check + lint + typecheck + test

# 端到端与发版校验
pnpm run test:e2e:auto       # 自动拉起隔离中继与中心跑完 E2E 断言（需先 build）
pnpm run pack:smoke          # 校验 13 个公开 npm 包的打包产物完整性
pnpm run verify:release      # 校验所有公开包版本、tag 与 CHANGELOG 一致性
```

- **依赖变更**：修改任意 `package.json` 依赖后必须同步更新 `pnpm-lock.yaml`，并确认 `pnpm install --frozen-lockfile` 通过。
- **提交信息（Conventional Commits）**：`<type>(<scope>): <subject>`
  - `type`：`feat`、`fix`、`perf`、`refactor`、`docs`、`style`、`test`、`build`、`ci`、`chore`、`revert`、`release`
  - `scope`：工作区目录名（`server`、`web`、`worker`、`electron`、`core`、`shared`、`plugin-sdk`、`mcp-kit`、`sdk`、`ui`、`files`、`git`、`shell`、`policy-guard`）或仓库级 scope（`docs`、`scripts`、`deps`、`tooling`、`release`、`repo`），支持逗号多选；标题 ≤ 120 字符，末尾不加句号。

## 8. 禁止事项（Red Lines）

- 禁止在 `mcps/*` 中引入 `@iss-ai/mcp-center-mcp-kit`、`@iss-ai/mcp-center-core` 或 `@modelcontextprotocol/sdk`。
- 禁止通过注释禁用 ESLint 依赖边界规则来绕过架构约束。
- 禁止手工修改 `CHANGELOG.md`（由 `pnpm run release` / `release-it` 自动生成）。
- 禁止只更新中文或英文 i18n 而遗漏其余 14 种语言词典。
- 禁止在未通过 `pnpm run check`（或至少 `format:check` + `lint` + `typecheck` + 相关单测）的情况下宣称任务完成或提交代码。
