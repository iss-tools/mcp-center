# 控制台 HTTP & WebSocket API

本地控制台接口默认监听 `http://127.0.0.1:8899`（仅回环地址），请求与响应统一使用 JSON。

三条通用约定：

- **写操作必须携带 `x-mcp-center: 1`**：所有 `POST` / `PUT` / `DELETE` 缺少该请求头均返回 `400`，防止跨站请求伪造。
- **错误响应统一格式**：`{ "error": "原因说明" }`，配合对应 4xx / 5xx 状态码。
- **配置更新采用局部 Patch**：只提交变更字段，避免覆盖服务端实时维护的隧道或时间戳字段。

## 接口总览

| 方法           | 路径                                                | 说明                                                 |
| -------------- | --------------------------------------------------- | ---------------------------------------------------- |
| `GET`          | `/api/health`                                       | 健康检查与版本信息                                   |
| `GET`          | `/api/state`                                        | 全量状态快照（配置、运行态、目录、插件、审批、日志） |
| `GET`          | `/api/logs?limit=200`                               | 最近审计与运行日志                                   |
| `DELETE`       | `/api/logs`                                         | 清空内存日志缓冲（磁盘按天归档保留）                 |
| `GET`          | `/api/commands?date=YYYY-MM-DD&limit=200`           | 命令执行历史与可用归档日期列表                       |
| `GET`          | `/api/approvals`                                    | 当前待审批列表与最近 30 条审批历史                   |
| `POST`         | `/api/approvals/:id`                                | 批准（`allow`）或拒绝（`deny`）指定审批项            |
| `GET`          | `/api/servers`                                      | MCP 列表（配置 + 运行态 + 自带出口 + 能力明细）      |
| `POST`         | `/api/servers`                                      | 新增单个 MCP                                         |
| `POST`         | `/api/servers/import`                               | 事务性批量导入 MCP                                   |
| `PUT`          | `/api/servers/:id`                                  | 局部更新指定 MCP                                     |
| `DELETE`       | `/api/servers/:id`                                  | 删除指定 MCP（含内置 MCP）                           |
| `POST`         | `/api/servers/:id/refresh`                          | 重连并刷新指定 MCP 的工具与能力清单                  |
| `GET`          | `/api/catalog`                                      | 当前对外只读工具目录                                 |
| `GET`          | `/api/endpoints`                                    | 全部出口列表（分组 + MCP 自带出口）                  |
| `POST`         | `/api/endpoints`                                    | 新建分组                                             |
| `PUT`          | `/api/endpoints/:id`                                | 修改分组                                             |
| `POST`         | `/api/endpoints/:id/rotate-channel`                 | 轮换分组的独立访问凭证                               |
| `DELETE`       | `/api/endpoints/:id`                                | 删除分组（不可删除 MCP 自带出口）                    |
| `GET`          | `/api/tools?endpoint=<id>`                          | 获取全量或指定出口的客户端可见工具清单               |
| `POST`         | `/api/tools/call`                                   | 按 MCP 或按出口直接调用工具                          |
| `POST`         | `/api/policy/evaluate`                              | 策略试算（不执行、不触发审批）                       |
| `GET`          | `/api/policy/stats`                                 | 最近 800 条审计日志中的规则命中统计                  |
| `PUT` / `POST` | `/api/config`                                       | 局部更新系统、连接与插件配置                         |
| `POST`         | `/api/relay/local/start` \| `stop`                  | 启动 / 停止托管本地中继进程                          |
| `POST`         | `/api/relay/connect` \| `disconnect` \| `reconnect` | 控制中心与中继的连接                                 |
| `POST`         | `/api/relay/rotate-channel`                         | 轮换全局频道密钥并自动重连                           |
| `POST`         | `/api/ingress/auth/login`                           | 发起 Cloudflare 浏览器授权会话                       |
| `POST`         | `/api/ingress/tunnel/start` \| `stop`               | 启动（临时或命名）/ 停止 Cloudflare 隧道             |
| `POST`         | `/api/ingress/custom`                               | 配置自有穿透 / 反向代理公网入口                      |
| `POST`         | `/api/ingress/local`                                | 清除公网入口，仅保留本机访问                         |
| `WS`           | `/ws`                                               | 实时状态快照与增量事件流                             |

## 状态、日志与命令历史

### `GET /api/health`

```json
{ "ok": true, "version": "0.1.0" }
```

### `GET /api/state`

返回 `StatePayload`，包含：

- `config`：完整 `AppConfig`（含 `locale`、`theme`、`approvalSound`、`servers`、`endpoints`、`ingress`、`plugins`）
- `status`：`RuntimeStatus`（版本、工作区、端口、配置文件路径、工具/MCP 统计、`relay`、`localRelay`、`ingress`、`exposure`）
- `servers`：`ServerState[]`
- `endpoints`：`EndpointSummary[]`
- `catalog`：`CatalogTool[]`
- `plugins`：`PluginInfo[]`
- `approvals`：当前 `pending` 状态的 `ApprovalRequest[]`
- `logs`：最近 200 条 `LogEntry[]`
- `tools`：全量对外工具名数组

### `GET /api/logs` & `DELETE /api/logs`

- `GET /api/logs?limit=200` 返回 `{ "logs": LogEntry[] }`。
- `DELETE /api/logs` 清空内存环形缓冲，磁盘 `~/.mcp-center/logs/audit-YYYY-MM-DD.json` 保留。

### `GET /api/commands`

查询按天归档的 Shell 命令执行记录（`~/.mcp-center/commands/YYYY-MM-DD.json`）：

- 查询参数：`date=YYYY-MM-DD`（可选，不传时返回最近跨日汇总）、`limit=200`（可选）。
- 响应：`{ "dates": ["2026-12-12", ...], "commands": CommandRecord[] }`。

## 审批

- `GET /api/approvals`：返回 `{ "pending": ApprovalRequest[], "history": ApprovalRequest[] }`（历史保留最近 30 条）。
- `POST /api/approvals/:id`：请求体 `{ "decision": "allow" | "deny" }`。成功返回 `200 { ok: true, approval }`；决策非法返回 `400`，审批不存在或已处理返回 `404`。

## MCP 注册表

### `GET /api/servers`

返回所有注册项（合并配置、运行态 `state`、派生出口 `endpoint`、裸工具名 `toolNames` 以及 `capabilities` 包含 `tools` / `resources` / `prompts` / `guard`）及当前工具目录。

### `POST /api/servers` & `POST /api/servers/import`

- `POST /api/servers`（单个注册）示例请求体：

```json
{
  "id": "echo",
  "name": "Echo",
  "transport": "stdio",
  "command": "node",
  "args": ["scripts/e2e/fixtures/echo-mcp.mjs"],
  "enabled": true,
  "expose": true
}
```

- `POST /api/servers/import`（事务性批量导入，任一条校验失败则整批回滚返回 `400`）示例请求体：

```json
{
  "servers": [
    {
      "id": "docs",
      "name": "Docs",
      "transport": "http",
      "url": "https://mcp.example.com/mcp"
    }
  ]
}
```

### `PUT /api/servers/:id`、`DELETE /api/servers/:id`、`POST /api/servers/:id/refresh`

- `PUT` 支持局部更新；显式传入 `{}` / `[]` / `""` 可清空对应字段；`builtin` 条目的 `transport` 锁定不可修改。
- `DELETE` 可删除任意 MCP（含内置工具集），其自带出口立即返回 `404`。
- `POST /:id/refresh` 强制重连并重新拉取 `tools/list` 及能力探测，同时广播 `catalog` 变更。

## 出口与分组

### `GET /api/endpoints`

返回所有分组（`kind: "group"`）与 MCP 自带出口（`kind: "mcp"`）。自带出口实时派生、不落盘，不可通过 `/api/endpoints/:id` 修改或删除。

### `POST /api/endpoints` & `PUT /api/endpoints/:id`

关键字段：

- `id`：`^[a-z][a-z0-9-]{1,31}$`，不可与现有 MCP 或分组重名；
- `sources`：`'*'` 或 MCP id 数组；
- `naming`：`'auto'`（默认）| `'qualified'` | `'flat'`；
- `transports`：`['stdio' | 'http' | 'relay']` 非空子集（全局最多一个启用出口声明 `stdio`）；
- `channel`：可选，开启分组独立访问凭证时由服务端生成并锁定；
- `tools`：可选 `{ allow?: string[], deny?: string[] }`。

### `POST /api/endpoints/:id/rotate-channel` & `DELETE /api/endpoints/:id`

- `rotate-channel`：为分组重新生成专属 `channel` 凭证，旧凭证立即失效。
- `DELETE`：仅允许删除用户分组；对 MCP 自带出口调用返回 `400`。

## 工具调试与直接 HTTP 调用

### `GET /api/tools`

不带参数返回全量目录；带 `?endpoint=<id>` 返回该出口下客户端实际可见的工具清单与命名结果（出口不存在返回 `404`，停用返回 `409`）。

### `POST /api/tools/call`

请求体支持 `server`（按 MCP 直调，跳过 `expose` 与 `tools.allow/deny`）或 `endpoint`（按出口调用，与真实客户端走完全一致校验）二选一：

```json
{
  "server": "files",
  "tool": "fs_read",
  "arguments": { "path": "README.md" }
}
```

返回 `{ "ok": boolean, "target": {...}, "durationMs": number, "result": CallToolResult }`。工具自身返回 `isError: true` 时 HTTP 状态仍为 `200`（`ok: false`）。

## 策略试算与统计

- `POST /api/policy/evaluate`：传入 `{ serverId?, tool, operation?, command?, targetPath?, arguments? }`，走与真实拦截相同的 `Pipeline.explain` 路径，返回 `{ ok, target, operation, decision, reason, ruleId, steps }`，不执行也不触发审批。
- `GET /api/policy/stats`：统计最近 800 条审计日志中各 `ruleId` 的命中次数、决策与最近触发记录。

## 系统配置、中继与公网入口

### `PUT /api/config`（`POST` 等价）

提交局部配置 patch（支持 `workspace`、`uiPort`、`relayUrl`、`channel`、`autoConnect`、`approvalSound`、`locale`、`theme`、各类超时、`maxOutputChars`、`plugins`）。返回 `{ ok: true, config, restartRequired }`。

- 若提交 `servers` 或 `endpoints` 字段将返回 `400`，请分别使用 `/api/servers` 与 `/api/endpoints`。
- 仅更新 `plugins['policy-guard'].roots` 不会覆盖已有规则表。

### 中继与公网入口接口

- 中继控制：`POST /api/relay/local/start`、`stop`、`connect`、`disconnect`、`reconnect`、`rotate-channel`。
- 公网入口：`POST /api/ingress/auth/login`（Cloudflare 浏览器授权）、`POST /api/ingress/tunnel/start`（支持可选 `{ hostname }` 启动命名隧道，返回 `202` 并经 `/ws` 推送进度）、`POST /api/ingress/tunnel/stop`、`POST /api/ingress/custom`（`{ origin, useAsRelay? }`）、`POST /api/ingress/local`。

## WebSocket `/ws`

建连后立即下发一次 `snapshot`（`StatePayload`），随后按需推送增量事件：

| 事件 `type`         | 载荷                 | 触发时机                         |
| ------------------- | -------------------- | -------------------------------- |
| `snapshot`          | `StatePayload`       | 首次连接                         |
| `log`               | `LogEntry`           | 新增审计或运行日志               |
| `approval`          | `ApprovalRequest`    | 新增待审批请求                   |
| `approval-resolved` | `ApprovalRequest`    | 审批被批准、拒绝或超时           |
| `config`            | `AppConfig`          | 配置保存或变更                   |
| `catalog`           | 无                   | 工具目录或出口视图变化           |
| `status`            | 可选 `RuntimeStatus` | 中继、本地中继或公网入口状态变化 |
