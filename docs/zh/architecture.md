# 架构与扩展指南

MCP Center 的核心定位是**本机优先的 MCP 注册发现中心与策略网关**。架构围绕四条硬边界展开：

1. **MCP 是数据，不是硬编码分支**：无论是内置工具集（`files` / `git` / `shell` / `center`）还是外部 `stdio` / `http` / `sse` 服务，均作为一条注册项进入系统，能力由 `tools/list` 动态发现。
2. **核心只认契约，不认识具体实现**：`packages/core` 只依赖 `CenterPlugin` 与 `McpPackage` 两个契约；唯一装配点在 `apps/server/src/app.ts`。
3. **源（Server）与出口（Endpoint）分离**：源负责「工具从哪来」，出口负责「对外暴露什么」。每个 MCP 自动派生自带出口 `/mcp/<id>`，用户可创建分组聚合多个 MCP。
4. **目录即角色**：`apps/` 放可独立启动的进程，`packages/` 放核心库，`mcps/` 放内置工具集，`plugins/` 放策略插件。

## 工作区结构（15 个包）

- **对外主入口（4 个）**：`@iss-ai/mcp-center`（`apps/server`）、`@iss-ai/mcp-center-sdk`（`packages/sdk`）、`@iss-ai/mcp-center-ui`（`packages/ui`）、`@iss-ai/mcp-center-client`（`packages/client`）
- **内部 / 高级扩展模块（11 个）**：`packages/shared`、`packages/plugin-sdk`、`packages/mcp-kit`、`packages/core`、`mcps/files`、`mcps/git`、`mcps/shell`、`plugins/policy-guard`、`apps/worker`、`apps/web`（私有）、`apps/electron`（私有）

```text
apps/                   可独立启动的应用
├── server/             主进程与编程库（@iss-ai/mcp-center）：stdio MCP + HTTP 出口 + 控制台 API + 隧道托管（bin: mcp-center）
├── web/                私有独立 Vite 壳，消费 @iss-ai/mcp-center-ui（静态产物）
├── worker/             轻量本地中继：按 channel 维护出站 WebSocket 并转发 JSON-RPC
└── electron/           Electron 桌面端：本地服务托管、原生目录选择器与多平台打包

packages/               核心、SDK、Client 与 UI 库（不直接对用户启动）
├── shared/             纯类型、控制面 DTO、常量与纯函数（Node.js 辅助函数隔离在 @iss-ai/mcp-center-shared/node）
├── plugin-sdk/         插件契约：CenterPlugin / PluginHost / CallContext / GuardContext
├── mcp-kit/            工具集脚手架：McpPackage、adaptToolMap 适配器、统一注册包装、授权与路径解析
├── core/               核心引擎：注册表、发现、网关、出口视图、策略管线、审批、审计、ConfigStore 与配置迁移
├── client/             轻量跨端 HTTP/WS 客户端（@iss-ai/mcp-center-client；零 Node.js 依赖，仅依赖 shared）
├── sdk/                最外层全能力扩展门面（@iss-ai/mcp-center-sdk）：嵌入启动、自定义 MCP/插件/持久化扩展、进程内操作与 /client 转发
└── ui/                 自包含可嵌入 Vue 3 + UnoCSS + Reka UI 控制台组件库（@iss-ai/mcp-center-ui）

mcps/                   内置工具集（以 builtin MCP 身份装配进主进程）
├── files/              fs_list / fs_tree / fs_stat / fs_find / fs_search / fs_read / fs_write / fs_append / fs_edit / fs_mkdir / fs_move / fs_copy / fs_delete
├── git/                git_status / git_diff / git_log / git_show / git_blame / git_remote / git_branch / git_branch_delete / git_add / git_restore / git_reset / git_checkout / git_merge / git_stash / git_commit / git_fetch / git_pull / git_push
└── shell/              sh_which / sh_run / sh_job_list / sh_job_output / sh_job_wait / sh_job_kill

plugins/                运行在中心进程内的策略插件
└── policy-guard/       目录边界、命令正则、MCP/工具规则与可解释试算
```

## 分层与依赖方向

```mermaid
flowchart TB
  Electron["apps/electron<br/>桌面端壳 · 托管 server / worker · 加载 web"]
  Web["apps/web<br/>Vue 3 控制台（仅通过 HTTP / WS 通信）"]
  Worker["apps/worker<br/>独立中继进程（仅按 channel 转发 JSON-RPC）"]
  Server["apps/server<br/>CLI · stdio / HTTP / Relay · Console API · 唯一装配点"]
  Core["packages/core<br/>Registry · Discovery · Gateway · Endpoint · Pipeline · Approvals · Audit"]
  Kit["packages/mcp-kit<br/>McpPackage / Registrar"]
  Sdk["packages/plugin-sdk<br/>CenterPlugin / PluginHost"]
  Client["packages/client<br/>控制面与开放 API HTTP/WS 客户端"]
  Mcps["mcps/files · git · shell"]
  Plugin["plugins/policy-guard"]
  Shared["packages/shared<br/>纯类型与纯函数（含 /node 子路径）"]

  Electron -.托管进程.-> Server & Worker
  Web -.HTTP / WS.-> Server
  Worker -.WebSocket.-> Server
  Server --> Core & Kit & Mcps & Plugin
  Core --> Kit & Sdk
  Plugin --> Sdk
  Client --> Shared
  Kit & Sdk & Core & Server & Worker & Web --> Shared
```

依赖方向严格单向：`shared → plugin-sdk → mcp-kit → core → apps/server`，同时 `packages/client` 与 `packages/ui` 仅依赖 `shared`（`ui → client → shared`）。`apps/web` 与 `apps/electron` 不 import 任何后端运行时源码。

## 包职责边界

| 包                     | 负责                                                                                                  | 明确不做                                          |
| ---------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `packages/shared`      | 配置 v4、控制面 DTO、出口、注册项、目录、策略、状态、工具名拆分，以及 `/node` 子路径的 Node 辅助函数  | 不感知运行时；根入口保持 100% 浏览器安全          |
| `packages/plugin-sdk`  | `CenterPlugin` 契约、`PluginHost`（默认值 / 归一化 / 最严合并 / 异常隔离）                            | 不含任何具体安全规则                              |
| `packages/mcp-kit`     | `McpPackage` 契约、`adaptToolMap` 适配、统一注册包装（授权 + 审计 + 耗时 + 异常转错误）、路径解析     | 不含任何具体业务工具                              |
| `packages/core`        | 注册表、发现与热更新、网关调用、出口视图、审批队列、审计与命令历史、配置迁移、诊断工具（`center`）    | 不监听端口、不感知 UI、不 import 具体插件或工具集 |
| `mcps/*`               | 纯业务函数、Zod schema 与 toolMap 导出（仅依赖 `zod`）                                                | 不依赖 `mcp-kit` / `core` / MCP SDK，不做策略判断 |
| `plugins/policy-guard` | 目录边界、命令正则、MCP/工具规则与 `explain` 试算                                                     | 不依赖 `core` 或 `server`                         |
| `apps/server`          | stdio / Streamable HTTP / Relay 传输、控制台 API 与静态托管、Cloudflare 隧道、唯一装配点              | 不含业务策略规则                                  |
| `apps/worker`          | channel 房间管理、`POST /mcp` JSON-RPC 转发、健康检查                                                 | 不解析工具名，不缓存结果                          |
| `packages/client`      | 轻量跨端（浏览器/Node）控制面 HTTP、WebSocket 实时事件与 `/api/v1` 开放 API 客户端                    | 不含 Node 专属 API，不耦合任何 UI 框架            |
| `packages/sdk`         | 最外层扩展门面：`createMcpCenter` 构建器、自定义 MCP/插件/Store 辅助函数、进程内领域 API 与 `/client` | 不被 `core` / `server` / `ui` 反向依赖            |
| `packages/ui`          | 自包含 16 语言 Vue 3 控制台组件库、主题切换、自定义 i18n/存储/传输适配器、UnoCSS preset               | 不 import 后端源码，不依赖 `packages/sdk`         |
| `apps/web`             | 独立 Vite 壳，挂载 `@iss-ai/mcp-center-ui` 产出静态控制台资源                                         | 不 import 后端源码                                |
| `apps/electron`        | 桌面窗口、托盘/生命周期管理、内嵌 server/worker 打包与原生目录选择器                                  | 不修改核心协议与策略逻辑                          |

## 核心代码目录

```text
apps/server/src/
  index.ts                   纯编程库导出（startMcpCenter、ConfigStore、类型，无模块加载副作用）
  app.ts                     唯一装配点（plugins + mcps）、配置热监听、传输层、优雅关闭
  cli.ts                     CLI 参数解析与进程生命周期（bin: mcp-center）
  mcp/gateway-server.ts      低层 MCP Server，按活视图响应 tools/list 与 tools/call
  transports/stdio.ts        桌面客户端 stdio 传输（单进程单出口）
  transports/http-exit.ts    /mcp/<id> Streamable HTTP 出口与会话池
  transports/relay-client.ts 出站 WebSocket 客户端、心跳、指数退避重连、热通知
  console/server.ts          127.0.0.1 控制台 HTTP 服务、CORS、写操作闸门、/ws 广播
  console/routes/            state / servers / endpoints / tools / policy / config / relay / ingress
  console/static.ts          托管打包后的 public/ 控制台静态产物
  ingress/                   cloudflared 下载与授权、快速/命名隧道、本地中继托管

apps/electron/src/
  main.ts                    主进程：启动托管服务、创建窗口、IPC（目录选择/外链）
  preload.ts                 安全桥接 window.mcpCenterDesktop

packages/ui/src/
  McpConsole.vue             完整可嵌入控制台外壳（侧边导航、告警横幅、审批弹窗栈与接入指南）
  McpCenterProvider.vue      宿主配置 Provider（baseUrl、鉴权头、i18n 覆写与持久化适配器）
  views/                     Overview / Mcp / Groups / Tools / Api / Plugin / Approvals / Logs / Settings / SystemSettings
  composables/               useCenter（HTTP+WS 状态）、useI18n（16 语言）、useTheme（跟随系统/浅/深）
  i18n/                      zh-CN.ts / en.ts / messages.ts（16 种语言词典）

packages/core/src/
  config/                    v1→v4 迁移、原子写入（tmp + rename，0600）、桌面端安全工作区推导
  registry/                  注册表持久化与按传输方式裁剪归一化
  discovery/                 连接池、tools/list 聚合、resources/prompts 探测、list_changed 热更新
  endpoint/                  自带出口派生、分组视图计算与命名解析
  gateway/                   工具名解析、暴露校验、管线调用与转发
  pipeline/                  AsyncLocalStorage 两段式拦截会话、审批挂起与审计落盘
  approvals/                 内存审批队列与超时回收
  audit/                     AuditLogger（按天 JSON + 30 天清理）与 CommandHistoryStore
  upstream/                  builtin / stdio / http / sse 适配器
  builtin/                   诊断工具集（probe_echo / center_info / policy_check）
  runtime.ts                 CenterRuntime：统一门面与事件分发
```

## 关键设计决策

- **内置工具集也作为标准 MCP 注册项**：每个内置工具集（`files` / `git` / `shell` / `center`）注册为 `transport: 'builtin'`，与外部 MCP 共享同一条发现、出口、命名与拦截路径；唯一区别是 `transport` 锁定不可改，但可自由停用或删除。
- **两段式统一拦截管线**：所有调用先在网关层执行 `pre` 阶段拦截（检查 `serverId` / `tool` / `arguments`），内置工具在执行前补充 `operation` / `command` / `targetPath` 执行 `settle` 阶段拦截；`Pipeline` 通过 `AsyncLocalStorage` 将两段合并为同一次判定，确保一张规则表同时约束内外 MCP 且 `ask` 只触发一次审批。
- **出口是「活视图」而非静态容器**：MCP 自带出口由 `serverEndpoint()` 实时派生不落盘；分组落盘但每次 `tools/list` 实时计算，增删 MCP 或修改过滤立即生效。单 MCP 出口默认暴露裸名（`fs_read`），多 MCP 分组使用 `<mcpId>__<tool>` 避免重名。
- **单频道多出口与独立凭证**：中继默认通过 `?channel=<token>&endpoint=<id>` 复用同一条隧道承载任意出口；对需要对外分享的分组，可开启**独立访问凭证**，将其锁定到专属 `channel` 防止越权访问其他出口。
- **CLI 无控制台模式热同步**：IDE 拉起的 `mcp-center --no-control` 进程监听 `~/.mcp-center/config.json`，在 Web 或桌面端修改策略与 MCP 列表后自动热加载，避免双进程状态割裂。

## 扩展点

### 1. 新增外部 MCP（零代码）

通过控制台「MCP 列表」粘贴 JSON 或调用 `POST /api/servers` / `POST /api/servers/import`，即刻持久化、连接发现并广播 `notifications/tools/list_changed`。

### 2. 新增内置工具集（`mcps/<domain>`）

在 `mcps/<domain>/src/` 按规范拆分 `types.ts`、`helpers.ts`、`actions.ts`、`schema.ts` 与 `index.ts`（仅依赖 `zod`，导出纯函数、schema 与 `<domain>ToolMap`），再在 `apps/server/src/builtin-mcps.ts` 中通过 `adaptToolMap()` 接入授权与上下文并加入 `builtinMcps` 即可。

### 3. 新增策略插件（`CenterPlugin`）

在 `plugins/<name>/src/index.ts` 实现 `CenterPlugin` 契约，在 `apps/server/src/app.ts` 的 `new PluginHost([...])` 中加入即可；配置持久化、控制台插件列表摘要与最严合并均自动生效。

### 4. 新增传输协议

1. 在 `packages/shared/src/registry.ts` 扩展 `ServerTransport`。
2. 在 `packages/core/src/upstream/` 实现 `Upstream` 适配器并在 `createUpstream()` 中分发。
3. 在 `packages/core/src/registry/normalize.ts` 补充字段校验与裁剪规则。

网关、发现层、出口与控制台均无需改动。
