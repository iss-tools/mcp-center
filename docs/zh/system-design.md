# 系统设计

本文阐述 MCP Center 的运行模型、配置 v4 结构、发现与出口机制、网关拦截链路、传输协议、桌面端托管及持久化与容错策略。分层边界见 [architecture.md](architecture.md)，接口清单见 [control-api.md](control-api.md)。

## 1. 运行模型

一个 `mcp-center` 进程围绕唯一的 `CenterRuntime` 实例同时承载以下能力：

| 入口           | 职责                                                   | 监听方式                |
| -------------- | ------------------------------------------------------ | ----------------------- |
| stdio MCP      | 供 Claude Desktop / Cursor 等桌面客户端直接接入        | 进程 `stdin` / `stdout` |
| 本地 HTTP 出口 | 供脚本与支持 Streamable HTTP 的客户端访问 `/mcp/<id>`  | `127.0.0.1:8899`        |
| 中继客户端     | 出站 WebSocket 拨号连接 relay，供网页/远程 AI 接入     | 无本地监听（主动外拨）  |
| 控制台服务     | REST API + `/ws` 实时推送 + 静态前端资源               | `127.0.0.1:8899`        |
| 子进程托管     | 按需拉起本地中继（`apps/worker`）与 `cloudflared` 隧道 | 由子进程监听            |

所有工具调用统一经过四段链路：

```text
请求 → 出口视图与网关（拆名 / 查注册表 / 暴露与过滤校验）
     → 插件拦截管线（pre/settle 合并 → 审批挂起 → 审计落盘）
     → 发现层（获取已连接上游或懒连接）
     → 上游适配器（builtin / stdio / http / sse）
```

## 2. 配置模型（v4）

配置文件默认位于 `~/.mcp-center/config.json`（权限 `0600`），目录可通过 `MCP_CENTER_HOME` 覆盖，文件路径可通过 `MCP_CENTER_CONFIG` 单独指定。

```ts
interface AppConfig {
  version: 4
  workspace: string // 内置工具默认工作区（桌面端异常 cwd 自动回退至主目录）
  uiPort: number // 控制台与本地 HTTP 出口端口（1024-65535，默认 8899）
  relayUrl: string // 中继出站地址（默认 http://127.0.0.1:8787）
  channel: string // 默认房间密钥（8-64 位，同时作为中继访问凭证）
  autoConnect: boolean // 启动时自动连接中继
  approvalSound: boolean // 新待审批到达时播放提示音（默认 true）
  locale: 'auto' | LocaleCode // 界面语言（auto 自动检测浏览器/系统语言，支持 16 种）
  theme: 'auto' | 'light' | 'dark' // 外观主题（默认 auto 跟随系统）
  approvalTimeoutMs: number // 人工审批超时（默认 120000ms）
  shellTimeoutMs: number // 前台 Shell 命令超时（默认 120000ms）
  mcpTimeoutMs: number // 上游 MCP 默认连接与调用超时（默认 120000ms）
  mcpProbeTimeoutMs: number // resources/prompts 后台探测超时（默认 10000ms）
  relayTimeoutMs: number // 中继转发单次请求超时（默认 150000ms）
  maxOutputChars: number // 内置工具单次输出截断上限（默认 30000）
  servers: ServerEntry[] // MCP 注册表
  endpoints: Endpoint[] // 用户自定义分组列表
  ingress: IngressConfig // 公网入口（local / cloudflare-quick / cloudflare-named / custom）
  plugins: Record<string, unknown> // 插件配置映射，核心不解释内部字段
  createdAt: string
  updatedAt: string
}
```

### 版本迁移与原子持久化

- **自动迁移（只前进不回退）**：
  - `v1` 顶层 `policy` → 迁入 `plugins['policy-guard']`（插件内再将 v1 规则编译为 v2）；
  - `v2` 缺失 `servers` → 补齐内置源；
  - `v3` 单条 `local` 内置源 → 按装配拆分为 `files` / `git` / `shell` / `center` 并继承开关与超时；
  - `v3` 缺失 `endpoints` → 补齐默认全量分组 `all`；
  - 旧目录 `~/.mcp-bridge/config.json` → 首次启动只读迁移一次；
  - 旧版 `*.trycloudflare.com` 写入 `relayUrl` → 自动迁回 `ingress` 并将 `relayUrl` 复位为本机中继。
- **原子写入**：先写同目录 `*.tmp` 文件再 `fs.renameSync` 覆盖，避免半截配置；文件解析损坏时自动备份为 `config.json.broken-<timestamp>` 后回退默认配置。

## 3. 注册表与发现层

### 注册项约束

- `id` 需满足 `^[a-z][a-z0-9-]{1,31}$`，不允许下划线（保留 `__` 作工具名分隔符），全局唯一。
- `stdio` 必须提供 `command`；`http` / `sse` 必须提供可解析的 `url`；按传输方式自动裁剪无关字段。
- 坏条目在归一化时跳过并记日志，不阻塞整个服务启动。

### 发现与热更新状态机

```text
idle ──refresh──▶ connecting ──成功──▶ ready
                      │                  │
                      └──失败──▶ error ◀─┘
disabled（enabled=false，不连接）
```

- **并发去重与故障隔离**：同一上游同时仅执行一次刷新；单条上游异常不影响其他上游与服务启动。
- **懒连接**：调用到达时若上游尚未就绪，`upstreamFor()` 按需建连并刷新目录。
- **热更新（`notifications/tools/list_changed`）**：`stdio` / `http` / `sse` 适配器在连接时订阅清单变更通知，收到后在同一条连接上直接重拉 `tools/list`（不杀子进程、不断链）并向所有在线客户端广播 `notifications/tools/list_changed`。
- **能力探测**：连接就绪后按 `mcpProbeTimeoutMs` 顺带探测 `resources/list` 与 `prompts/list` 供详情页只读展示；不支持（`-32601`）视为为空而非错误。

## 4. 出口、分组与命名

- **自带出口（`kind: 'mcp'`）**：由每条 MCP 实时派生，路径 `/mcp/<id>`，不写入 `endpoints`，默认使用裸工具名（`flat`）。
- **用户分组（`kind: 'group'`）**：持久化在 `config.endpoints`，支持 `sources: '*'`（自动包含未来新增 MCP）或指定 MCP 数组、`tools.allow/deny` 二次过滤、以及可选的**分组专属 `channel`**（隔离访问权限）。
- **命名规则**：`naming: 'auto'` 在仅含 1 个 MCP 时使用裸名，多于 1 个时使用 `<mcpId>__<tool>`；解析端先按裸名精确匹配，未命中再按首个 `__` 拆分。
- **传输约束**：同一时刻最多允许一个启用的出口声明 `stdio`；HTTP 与 Relay 可同时承载任意数量出口。

## 5. 网关与两段式拦截管线

1. **工具解析与校验**：校验目标出口、MCP 注册态、`enabled`、`expose`（仅出口路径）及 `tools.allow/deny`（`deny` 优先，支持 `*` / `?`）。
2. **两段拦截（`Pipeline`）**：
   - 网关段（`pre`）：所有来源（内置 + 外部）均传入 `serverId` / `tool` / `arguments` 执行 `PluginHost.intercept()`；
   - 执行器段（`settle`）：内置工具动手前补充 `operation` / `command` / `targetPath` 再判一次；
   - `AsyncLocalStorage` 将两段绑定为同一次会话，取最严结论（`deny > ask > allow`），`ask` 仅入队一次审批。
3. **审批队列**：`ask` 挂起当前调用并通过 `/ws` 实时推送给控制台；批准后放行，拒绝或超过 `approvalTimeoutMs` 均以 `isError: true` 返回，不断开 MCP 协议连接。

## 6. 传输与公网入口

- **stdio**：低层 MCP `Server` 绑定 `stdin/stdout`，单进程单出口（可用 `--endpoint=<id>` 指定）。在 `--no-control` 模式下通过 `fs.watch` 监听配置文件变更自动热同步。
- **Local Streamable HTTP**：挂载在控制台端口 `/mcp/<id>`，按出口维护独立 MCP 会话池，工具目录变更时推送通知。
- **Relay（`apps/worker`）**：中心外拨 `/ws?channel=<token>`，每 20s 心跳、断线指数退避重连。远程客户端通过 `POST /mcp?channel=<token>&endpoint=<id>` 接入，中心按 `endpoint` 隔离会话。
- **公网入口（`IngressManager`）**：支持 `local`、`cloudflare-quick`、`cloudflare-named`、`custom` 四种模式；缺少 `cloudflared` 时自动下载独立二进制到 `~/.mcp-center/bin/`。当 `exposure.public` 由假变真时写入 `warn` 审计并在控制台高亮提示暴露的高危工具。

## 7. 控制台与 Electron 桌面端

- **控制台安全边界**：仅绑定 `127.0.0.1`、CORS 仅放行 localhost、所有写操作必须携带 `x-mcp-center: 1` 请求头。
- **控制台页面**：概览、MCP 列表、分组、工具调试、插件、权限审批、执行日志（审计日志 + 命令历史）、连接设置、系统设置（外观主题 / 16 语言 / 工作区与授权目录 / 端口 / 超时与提示音）。
- **Electron 桌面端（`apps/electron`）**：打包时将 `server`、`worker`、`web` 产物汇总到 `resources/`；启动后托管本地服务与中继进程，并通过 `preload.ts` 仅暴露最小化安全桥接（`getInfo`、`openExternal`、`pickDirectory`）。

## 8. 持久化与自动清理

```text
~/.mcp-center/
  config.json                     主配置（0600，原子覆盖）
  runtime.json                    活跃进程信息（退出时自动清理）
  logs/audit-YYYY-MM-DD.json      按天归档的审计日志 JSON 数组（启动回填，自动清理 30 天前）
  commands/YYYY-MM-DD.json        按天归档的 Shell 命令执行记录（自动清理 30 天前）
  trash/                          fs_delete 安全回收站
  bin/                            自动下载的 cloudflared 等二进制
```

## 9. 故障隔离与恢复

| 故障场景                | 系统行为                                               |
| ----------------------- | ------------------------------------------------------ |
| 单条上游连接失败        | 仅该上游置 `error` 并写审计，其余上游与服务正常启动    |
| `stdio` 子进程意外退出  | 当次调用返回错误并清理失效连接，下次调用自动重建       |
| `list_changed` 重拉失败 | 状态置 `error` 并保留旧工具目录，不造成服务闪断        |
| 插件抛出异常            | 隔离为 `deny` 并在原因中标明插件名，防止故障降级为放行 |
| 审批无人响应            | 到达 `approvalTimeoutMs` 自动标记 `expired` 并取消调用 |
| 配置文件损坏            | 自动备份为 `config.json.broken-*` 后以默认配置启动     |
| 中继断线                | 指数退避自动重连并在控制台实时展示重连状态             |
