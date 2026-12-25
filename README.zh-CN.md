<p align="center">
  <img src="./docs/assets/hero-zh.svg" alt="MCP Center — 本机优先的 MCP 控制中心与聚合网关" width="100%" />
</p>

<h1 align="center">MCP Center</h1>

<p align="center">
  <strong>本机优先的 Model Context Protocol (MCP) 网关、注册发现中心与零信任权限守卫</strong><br />
  一次注册，处处可用：统一托管本地与远程 MCP 服务，按需分组暴露，并在调用链路上提供插件化策略拦截、实时人工审批与审计追踪。
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong> · <a href="./docs/zh/architecture.md">架构指南</a> · <a href="./docs/zh/control-api.md">控制台 API</a> · <a href="./docs/zh/plugins.md">权限插件</a>
</p>

<p align="center">
  <code>Model Context Protocol</code> · <code>Node.js &gt;= 20.19</code> · <code>pnpm 9.12</code> · <code>TypeScript</code> · <code>Vue 3</code> · <code>Electron 35</code> · <code>16 种语言</code>
</p>

---

**MCP Center** 是一个运行在本机的 **MCP 注册发现中心、聚合网关与权限守卫**，架设在你的 AI 客户端与各类 Model Context Protocol 服务之间。

网页版 AI 无法直接拉起本地 `stdio` 进程，而桌面端 IDE（Claude Desktop、Cursor、Windsurf、Cline 等）又需要为每个客户端重复维护一份 MCP 配置，且缺乏统一的安全护栏。MCP Center 解决的正是中间这一层：**注册一次，全端复用；集中管控，按 MCP 与工具精细授权。**

## 为什么选择 MCP Center？

| 痛点场景           | 直接配置各客户端                                            | 使用 MCP Center                                                                      |
| ------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **配置重复维护**   | 需要在 Claude、Cursor、Windsurf 等多端反复粘贴 `mcpServers` | 本地 `stdio` / 远程 `http` / `sse` 统一注册一次，全端共享并热同步                    |
| **网页 AI 接本地** | 浏览器里的 AI 无法执行本地命令或访问本地代码仓库            | 内置本地中继 + 一键 Cloudflare 临时/命名隧道或自有域名入口，安全接入网页端 AI        |
| **工具名冲突噪音** | 多个 MCP 同时接入时工具名易冲突，或被迫挂上冗长前缀         | 单 MCP 出口保留干净裸名（`/mcp/files`）；多 MCP 分组自动使用 `<mcpId>__<tool>` 隔离  |
| **越界与高危风险** | AI 随意执行 Shell 命令或修改工作区外文件，缺少事前拦截      | 插件化 `policy-guard` 提供目录 `rw`/`ro` 边界、正则拦截与 `ask` 实时弹窗人工审批     |
| **调试与审计缺失** | 只能在对话里盲试工具，出错难定位，事后无执行留痕            | 内置按 Schema 自动生成的调试表单、直调 API（`POST /api/tools/call`）与 30 天审计归档 |

## 核心特性

### 统一注册、分组与聚合发现

- **多协议 MCP 托管（`builtin` / `stdio` / `http` / `sse`）**：统一管理本机 CLI 进程与远程 Streamable HTTP / SSE MCP 服务。
- **标准 JSON 批量导入**：直接粘贴 `mcpServers` 或 `servers` 配置片段即可一键批量注册。
- **单 MCP 自带出口 + 自定义分组**：每条注册项自动派生 `/mcp/<id>`（裸工具名，无前缀噪音）；同时支持创建**分组**（`/mcp/<groupId>`）聚合多个 MCP，自动以 `<mcpId>__<tool>` 避免重名，支持分组级工具过滤与独立访问凭证（`channel`）。
- **工具清单热更新**：自动订阅 `notifications/tools/list_changed`，上游工具变更即时同步，支持懒连接与断线自动恢复。

### 零信任权限守卫与审计

- **插件化 `policy-guard` 引擎**：支持授权目录边界（`rw` / `ro`）、Shell 命令正则规则、按 MCP / 工具级放行与拒绝策略，以及一键场景规则包。
- **实时人工审批（Human-in-the-Loop）**：命中 `ask` 规则的调用会自动挂起，在控制台或桌面端弹出实时审批卡片（支持提示音与超时自动取消）。
- **可解释的策略试算**：在控制台「策略试算」或通过 `policy_check` 工具模拟任意工具与参数调用，提前查看命中规则与最终判定结果。
- **结构化审计与命令历史**：按天以标准 JSON 归档调用日志与 Shell 执行记录，自动清理超过 30 天的过期文件，支持检索与导出。

### 多端接入、在线调试与跨平台控制台

- **本地中继 + 一键公网入口**：内置轻量中继服务（`127.0.0.1:8787`），支持一键拉起 **Cloudflare 临时/命名隧道** 或自有反向代理域名，提供一键轮换凭证与暴露面提醒。
- **在线工具调试器 &amp; 直调 HTTP API**：根据工具 `inputSchema` 自动渲染参数表单、展示原始 `CallToolResult`，并支持通过 `POST /api/tools/call` 无会话直接调用。
- **现代控制台与跨平台桌面端**：Vue 3 + UnoCSS + Reka UI 构建（同步发布为可嵌入组件包 `@iss-ai/mcp-center-ui`），支持 **16 种界面语言**（100% 全量词条覆盖、按需懒加载语言分包、自动检测系统/浏览器语言）、**跟随系统 / 浅色 / 深色** 主题，并提供 macOS / Windows / Linux Electron 桌面安装包。

## 内置工具集一览

首次启动即可开箱使用 4 组模块化内置 MCP 工具集：

| MCP ID   | 所属包                         | 包含工具                                                                                                                                                                                                                                          | 能力说明                                                                   |
| -------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `files`  | `@iss-ai/mcp-center-mcp-files` | `fs_list`、`fs_tree`、`fs_stat`、`fs_find`、`fs_search`、`fs_read`、`fs_write`、`fs_append`、`fs_edit`、`fs_mkdir`、`fs_move`、`fs_copy`、`fs_delete`                                                                                             | 受目录沙箱约束的浏览、目录树、查找搜索、读写追加编辑、移动复制与回收站删除 |
| `git`    | `@iss-ai/mcp-center-mcp-git`   | `git_status`、`git_diff`、`git_log`、`git_show`、`git_blame`、`git_remote`、`git_branch`、`git_branch_delete`、`git_add`、`git_restore`、`git_reset`、`git_checkout`、`git_merge`、`git_stash`、`git_commit`、`git_fetch`、`git_pull`、`git_push` | 完整 Git 工作流：查询追溯、暂存恢复回退、分支合并储藏、提交与远端同步      |
| `shell`  | `@iss-ai/mcp-center-mcp-shell` | `sh_which`、`sh_run`、`sh_job_list`、`sh_job_output`、`sh_job_wait`、`sh_job_kill`                                                                                                                                                                | 受控命令执行、命令检测、后台任务等待/查询/终止与进程树回收                 |
| `center` | `@iss-ai/mcp-center-core`      | `probe_echo`、`center_info`、`policy_check`                                                                                                                                                                                                       | 网关连通性探测、运行态信息查询与权限策略在线试算                           |

## 架构概览

```mermaid
flowchart TB
  Clients["MCP 客户端<br/>Claude Desktop · Cursor · Windsurf · 网页 AI · 自研 Agent"]
  Stdio["stdio 传输"]
  Http["本机 Streamable HTTP<br/>/mcp/id"]
  Relay["中继与公网入口<br/>Cloudflare / 自有隧道"]
  Endpoints["出口与分组<br/>自带 /mcp/mcpId · 分组 /mcp/groupId"]
  Gateway["统一网关与命名<br/>单 MCP 裸名 / 多 MCP mcpId__tool"]
  Pipeline["插件管线<br/>policy-guard · 审批队列 · 审计日志"]
  Discovery["发现层与运行态<br/>tools/list · 热更新 list_changed · 懒连接"]
  Registry["MCP 注册表<br/>builtin（files / git / shell / center）· stdio · http · sse"]

  Clients --> Stdio & Http & Relay
  Stdio & Http & Relay --> Endpoints
  Endpoints --> Gateway --> Pipeline --> Discovery --> Registry
```

## 快速开始

环境要求：**Node.js `>= 20.19`**、**pnpm `9.x`**。

### 1. 启动 Web 控制台与本地网关

```bash
pnpm install
pnpm run build
pnpm run dev
```

| 服务组件                          | 默认地址         |
| --------------------------------- | ---------------- |
| **Vite 开发控制台**               | `localhost:5173` |
| **生产控制台与本机 HTTP MCP**     | `127.0.0.1:8899` |
| **本地中继服务（`apps/worker`）** | `127.0.0.1:8787` |

### 2. 使用 Docker / Docker Compose 部署

```bash
# 构建镜像并在后台启动（配置、日志与命令历史持久化到命名卷）
docker compose up -d --build

# 如需挂载指定宿主机工作区目录
MCP_CENTER_HOST_WORKSPACE=/path/to/your/project docker compose up -d
```

也可以直接使用 Docker 命令运行：

```bash
docker build -t iss-ai/mcp-center:latest .
docker run -d --name mcp-center \
  -p 8899:8899 \
  -p 8787:8787 \
  -v mcp-center-data:/data/mcp-center \
  -v "$(pwd)":/workspace \
  iss-ai/mcp-center:latest
```

- 如通过局域网 IP、反向代理域名或自定义宿主机端口访问控制台，可通过环境变量 `MCP_CENTER_ALLOWED_HOSTS` 与 `MCP_CENTER_ALLOWED_ORIGINS` 放行对应主机名/来源（多个用英文逗号分隔，可信内网也可设为 `*`）。
- 如需单独运行独立中继容器，可执行 `docker compose --profile relay up -d`。

### 3. 启动或打包 Electron 桌面端

```bash
# 开发模式（自动托管本地服务与中继）
pnpm run dev:electron

# 构建工作区并生成自包含打包资源（server + worker + web）
pnpm run build:electron

# 构建各平台原生安装包
pnpm run dist:mac    # macOS (.dmg / .zip)
pnpm run dist:win    # Windows (.exe / portable)
pnpm run dist:linux  # Linux (.AppImage / .deb)
```

### 首次启动与本地数据目录

首次启动会自动初始化 `~/.mcp-center/`（`config.json` 权限 `0600`），生成随机 `channel` 凭证，并将当前工作目录设为默认授权工作区：

```text
~/.mcp-center/
├── config.json          # v4 配置文件：注册的 MCP、分组、策略规则与访问凭证
├── logs/                # 按天归档的结构化 JSON 审计日志（保留 30 天）
└── commands/            # 按天归档的 Shell 命令执行记录（保留 30 天）
```

## 接入客户端

### Claude Desktop / Cursor / Windsurf（`stdio`）

在桌面端客户端中将启动命令设为 `mcp-center`，参数填入 `--endpoint=all --no-control`（也可指定单个分组如 `--endpoint=coding`）：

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

在 `--no-control` 模式下，`mcp-center` 会持续监听 `~/.mcp-center/config.json`，当你在控制台或桌面端增删 MCP、调整分组或修改权限规则时自动热同步，无需重启 IDE。

### 本机 Streamable HTTP 客户端

支持 HTTP 传输的客户端或自动化脚本可直接连接本地 `127.0.0.1:8899` 端口：

- **单 MCP 出口（裸工具名）**：`/mcp/files`
- **自定义分组（带前缀隔离）**：`/mcp/coding`
- **全部已启用 MCP**：`/mcp/all`

### 批量导入已有 MCP 配置

打开控制台「MCP 列表 → 批量导入」，直接粘贴任意标准 `mcpServers` JSON：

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

### 网页版 AI / 远程 MCP 与直调 HTTP API

- **网页版 AI / 远程客户端**：在控制台「连接设置」中开启 **Cloudflare 临时隧道**、**Cloudflare 命名隧道** 或 **自有域名入口**，复制控制台生成的远端 MCP 地址即可使用。
- **直接 HTTP 调用工具**：向本地控制台（`127.0.0.1:8899`）的 `POST /api/tools/call` 发送 JSON 请求体（如 `{"endpointId": "files", "tool": "fs_list", "arguments": {"path": "."}}`），详见 [控制台 HTTP &amp; WS API](docs/zh/control-api.md)。

## 远程部署与修改远程项目

MCP Center 不仅适合个人本机使用，也可以直接部署在 **远程 Linux 服务器、云主机、测试机或 Docker 宿主机** 上，让你的本地 IDE（Cursor、Claude Desktop、Windsurf）或网页版 AI 安全地浏览、修改、构建、测试和提交 **远程项目代码**，无需反复同步文件：

- **直连远程代码仓库**：将 `MCP_CENTER_WORKSPACE`（或 Docker 的 `/workspace` 挂载卷）指向远程服务器的项目目录（如 `/srv/projects`），内置的 `files`、`git` 与 `shell` 工具集直接在远端原生执行，零同步延迟。
- **多项目分组隔离**：可按项目或环境创建独立**分组**（如 `/mcp/frontend`、`/mcp/ops-readonly`），为不同目录分别配置 `rw`（读写）或 `ro`（只读）权限，并开启分组专属 `channel` 凭证，确保不同客户端只能访问各自授权的仓库与工具。
- **三种安全接入方式**：
  1. **SSH 端口转发（零公网暴露，最推荐）**：远端保持默认监听 `127.0.0.1`，本地通过 `ssh -L 8899:127.0.0.1:8899 user@remote-server` 建立加密隧道后直接访问本地 `127.0.0.1:8899`。
  2. **私有组网（Tailscale / WireGuard / 内网）**：远端设置 `MCP_CENTER_UI_HOST=0.0.0.0`，并通过 `MCP_CENTER_ALLOWED_HOSTS` 与 `MCP_CENTER_ALLOWED_ORIGINS` 精确放行内网主机名或 IP。
  3. **Cloudflare 隧道 / 反向代理（网页 AI 与移动办公）**：使用内置 Cloudflare 临时/命名隧道或 Nginx/Caddy（配合 TLS 与鉴权），建议同时对写入、Shell 执行与 `git push` 开启 `ask` 实时人工审批。

## 多节点与共享中继配置

多台机器部署各自独立的 `mcp-center` 时，可以共用同一个独立中继服务（`apps/worker`），通过 `channel` 实现房间隔离与跨机器转发：

1. **启动共享中继**（中心节点或 VPS）：
   ```bash
   docker compose --profile relay up -d
   ```
   默认监听宿主机 `8788` 端口（可通过 `MCP_CENTER_STANDALONE_RELAY_PORT` 调整，监听地址由 `MCP_CENTER_BIND_HOST` 控制）。直接运行 `apps/worker` 或在容器中透传 `RELAY_DAEMON_SECRET` 环境变量即可启用守护进程连接鉴权；如需对外访问，请在该端口前挂载 TLS 反向代理或 Cloudflare Tunnel。
2. **连接各 `mcp-center` 节点**：
   - 在各节点的环境变量中设置与中继一致的 `RELAY_DAEMON_SECRET`。
   - 在控制台「连接设置 → 中继与隧道」中，将「中继地址（`relayUrl`）」改为共享中继地址（如 `<relay-origin>`），保持「自动连接」开启后保存。
3. **保持 `channel` 唯一**：每台机器生成或指定独立的「中继频道标识」（长度 8–64，仅含字母、数字、`_`、`-`），多个节点即可共用同一中继而互不干扰。
4. **按 `/c/<channel>/...` 路由访问与文件传输**：
   - **MCP 出口**：`<relay-origin>/c/<channel>/mcp/<endpointId>`（如 `/mcp/all`、`/mcp/files`）
   - **签名文件下载（支持 `Range` 206 分段）**：`<relay-origin>/c/<channel>/files/<id>`
   - **文件上传与元数据 API**：`<relay-origin>/c/<channel>/api/v1/files`（`POST` 上传 / `GET` 查询）

> 公网暴露场景下，`channel` 仅用于隧道路由，请在各节点的「连接与 API → 凭证与授权」中启用 API Key 或 OAuth 2.1 进行客户端鉴权。

## 隐私与安全

MCP Center 坚持 **本机/自托管数据主权** 与 **纵深防御** 设计，确保你的源代码、凭证与执行环境始终掌握在自己手中：

### 隐私保护与数据主权

- **100% 自托管、零遥测上报**：所有配置、MCP 注册信息、审计日志与命令历史均仅保存在你自己的本机或服务器（`~/.mcp-center/` 或 `/data/mcp-center`），无任何埋点、遥测或第三方云端中转（除非你主动开启隧道或自定义远端中继）。
- **最小化文件权限**：配置文件（`config.json`）与运行态信息（`runtime.json`）默认采用仅属主可读写权限（文件 `0600`、目录 `0700`），保护访问凭证与上游环境变量不被本机其他用户读取。
- **最小权限暴露面**：仅向 AI 暴露你显式授权的工具与目录；敏感项目可配置为 `ro` 只读，或直接排除在授权根目录之外。

### 纵深防御与权限守卫

所有工具调用在抵达上游 MCP 之前，均会经过 `PluginHost` 插件管线逐层校验：

1. **防符号链接逃逸的目录沙箱**：所有文件读写路径均会进行规范化与 `realpath` 真实路径解析，拦截符号链接越界或工作区外访问；文件删除默认走回收站机制，避免误删不可恢复。
2. **命令与工具级细粒度规则（`allow` / `ask` / `deny`）**：结合 Shell 命令正则（如拦截高危 `rm -rf` 或向 `main` 强推 `git push --force`）与 `mcpId` / `tool` 级规则，多插件并行裁决时始终以最高风险权重为准。
3. **实时人工审批（Human-in-the-Loop）**：命中 `ask` 规则的调用会立即挂起并进入审批队列，待你在控制台或桌面端确认放行/拒绝后才继续执行（支持提示音与超时自动取消）。
4. **控制面与中继通道加固**：控制台默认仅绑定 `127.0.0.1`，严格校验 `Host` / `Origin` 防范 DNS Rebinding，写接口强制校验 `x-mcp-center: 1` 防范 CSRF；中继按随机 `channel` 分房间隔离并支持一键轮换，本地守护进程 WebSocket 连接额外校验共享密钥。需注意控制台**未内置账号密码登录**，如向本机之外开放，请务必叠加 SSH 端口转发、VPN/Tailscale、Cloudflare Access 或反向代理鉴权。
5. **全链路审计与自动留存治理**：每次调用的命中规则、审批结果、耗时与 Shell 执行记录均按天以标准 JSON 归档（`~/.mcp-center/logs/` 与 `commands/`），自动清理超过 30 天的历史文件并支持导出审计。安全漏洞上报方式请参阅 [SECURITY.md](SECURITY.md)。

## 包结构

依赖方向严格单向：`shared → plugin-sdk → mcp-kit → core → apps/server`，同时 `packages/client` 与 `packages/ui` 仅依赖 `shared`（`ui → client → shared`）。`core` 不 import 任何具体插件或工具集，唯一装配点在 `apps/server/src/app.ts`。

### 对外主入口（4 个）

| 目录              | 包名                        | 职责                                                                                                                                       |
| ----------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/server`     | `@iss-ai/mcp-center`        | 主进程（CLI `mcp-center`）与编程库（`startMcpCenter`）：stdio MCP、HTTP 出口、中继客户端、控制台 API 与静态资源、隧道托管。                |
| `packages/sdk`    | `@iss-ai/mcp-center-sdk`    | 最外层全能力扩展门面 SDK（`createMcpCenter`、自定义 MCP/插件/持久化 Store 扩展、进程内全量领域操作，以及 `/client` 子入口）。              |
| `packages/ui`     | `@iss-ai/mcp-center-ui`     | 自包含的可嵌入 Vue 3 + UnoCSS + Reka UI 控制台组件库（`McpConsole`、`McpCenterProvider`，16 种懒加载语言、自定义适配器、浅/深/系统主题）。 |
| `packages/client` | `@iss-ai/mcp-center-client` | 轻量跨端（浏览器/Node）HTTP/WS 客户端，覆盖控制面 `/api/*`、`/ws` 实时流与开放 API `/api/v1/*`，仅依赖 `shared`。                          |

### 内部与高级扩展模块（11 个）

| 目录                   | 包名                                     | 职责                                                                                                                                                                                                                                                                         |
| ---------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`      | `@iss-ai/mcp-center-shared`              | 纯类型、控制面 DTO、常量与纯函数（配置 / 出口 / 注册项 / 策略 / 工具名 / 路径）；Node.js 辅助函数隔离在 `@iss-ai/mcp-center-shared/node`。                                                                                                                                   |
| `packages/plugin-sdk`  | `@iss-ai/mcp-center-plugin-sdk`          | 插件契约：`CenterPlugin`、`PluginHost`、`CallContext` / `GuardContext`。                                                                                                                                                                                                     |
| `packages/mcp-kit`     | `@iss-ai/mcp-center-mcp-kit`             | 工具集脚手架：`McpPackage` 契约、`adaptToolMap` 适配、统一注册包装、授权与路径解析。                                                                                                                                                                                         |
| `packages/core`        | `@iss-ai/mcp-center-core`                | 核心引擎：注册表、发现层、网关、出口视图、策略管线、审批队列、审计与命令历史、可插拔 `ConfigStore`、配置 v4 迁移、诊断工具。                                                                                                                                                 |
| `mcps/files`           | `@iss-ai/mcp-center-mcp-files`           | 文件工具集（13 个工具）：`fs_list`、`fs_tree`、`fs_stat`、`fs_find`、`fs_search`、`fs_read`、`fs_write`、`fs_append`、`fs_edit`、`fs_mkdir`、`fs_move`、`fs_copy`、`fs_delete`。                                                                                             |
| `mcps/git`             | `@iss-ai/mcp-center-mcp-git`             | Git 工具集（18 个工具）：`git_status`、`git_diff`、`git_log`、`git_show`、`git_blame`、`git_remote`、`git_branch`、`git_branch_delete`、`git_add`、`git_restore`、`git_reset`、`git_checkout`、`git_merge`、`git_stash`、`git_commit`、`git_fetch`、`git_pull`、`git_push`。 |
| `mcps/shell`           | `@iss-ai/mcp-center-mcp-shell`           | 命令工具集（6 个工具）：`sh_which`、`sh_run`、`sh_job_list`、`sh_job_output`、`sh_job_wait`、`sh_job_kill`。                                                                                                                                                                 |
| `plugins/policy-guard` | `@iss-ai/mcp-center-plugin-policy-guard` | 权限插件：目录边界、命令正则、按 MCP / 工具规则及可解释试算。                                                                                                                                                                                                                |
| `apps/worker`          | `@iss-ai/mcp-center-worker`              | 轻量中继服务：按 `channel` 分房间维护出站 WebSocket 并转发 HTTP JSON-RPC。                                                                                                                                                                                                   |
| `apps/web`             | `@iss-ai/mcp-center-web`                 | 私有独立 Vite 壳，消费 `@iss-ai/mcp-center-ui` 产出供 server / Electron 托管的静态控制台资源。                                                                                                                                                                               |
| `apps/electron`        | `@iss-ai/mcp-center-electron`            | 私有跨平台 Electron 桌面端壳，托管本地服务与中继进程，提供原生目录选择与多平台打包。                                                                                                                                                                                         |

## 常用命令

| 命令                                            | 说明                                                          |
| ----------------------------------------------- | ------------------------------------------------------------- |
| `pnpm run dev`                                  | 同时启动本地中继 + 中心服务 + Vite 开发控制台                 |
| `pnpm run dev:electron`                         | 开发模式启动 Electron 桌面端                                  |
| `pnpm run build`                                | 按依赖拓扑顺序构建全部 15 个工作区包                          |
| `pnpm run build:electron`                       | 全量构建并生成 Electron 打包资源                              |
| `pnpm run dist:mac` / `dist:win` / `dist:linux` | 打包 macOS / Windows / Linux 桌面安装包                       |
| `pnpm run check`                                | 发布闸门：Prettier 检查 + ESLint + 构建 + 类型检查 + 单元测试 |
| `pnpm test` / `pnpm run test:e2e:auto`          | 单元测试 / 自包含端到端集成测试                               |
| `pnpm run tunnel`                               | 命令行申请 Cloudflare Tunnel 并登记公网入口                   |
| `pnpm run release` / `pnpm run release:dry`     | 交互式升版本、同步工作区版本号、更新 `CHANGELOG.md` 并打 tag  |

## 文档索引

| 文档                                               | 内容                                                                       |
| -------------------------------------------------- | -------------------------------------------------------------------------- |
| [架构与扩展指南](docs/zh/architecture.md)          | 分层架构、15 个包职责边界、核心设计决策与扩展点                            |
| [系统设计](docs/zh/system-design.md)               | 运行模型、配置 v4 结构、发现层、出口与分组、网关管线、传输、桌面端与持久化 |
| [控制台 HTTP &amp; WS API](docs/zh/control-api.md) | 完整的本机控制台 REST 接口与 `/ws` 实时事件参考                            |
| [插件与权限策略](docs/zh/plugins.md)               | `CenterPlugin` 契约、`policy-guard` v2 规则与审批机制、自定义插件指南      |
| [产品需求文档（PRD）](docs/zh/mcp-center.prd.md)   | 产品定位、核心场景、功能矩阵与演进方向                                     |
| [开发与发布规范](docs/zh/conventions.md)           | 代码风格、Conventional Commits、`release-it` 与多平台自动发版流水线        |

## 参与贡献

欢迎提交 Issue 与 Pull Request！提交前请运行完整质量检查：

```bash
pnpm run format
pnpm run check
pnpm run test:e2e:auto
```

提交信息规范（`Conventional Commits`）与发版流程请参阅 [开发与发布规范](docs/zh/conventions.md)。

## 关键词

`mcp` · `model-context-protocol` · `mcp-server` · `mcp-gateway` · `mcp-hub` · `mcp-proxy` · `mcp-aggregator` · `claude-desktop` · `cursor` · `windsurf` · `cline` · `ai-agent` · `policy-guard` · `human-in-the-loop` · `cloudflare-tunnel` · `electron` · `typescript` · `vue3`
