# 插件与权限策略

MCP Center 的安全拦截能力全部由插件提供。核心引擎不内置任何硬编码安全策略，只负责收集上下文、按插件结论执行审批与审计。

## 插件契约（`@iss-ai/mcp-center-plugin-sdk`）

```ts
import type { CenterPlugin } from '@iss-ai/mcp-center-plugin-sdk'

interface CenterPlugin<TConfig = unknown> {
  name: string
  description: string
  version: string
  defaults(ctx?: PluginDefaultsContext): TConfig
  normalize(raw: unknown, previous?: TConfig, ctx?: PluginNormalizeContext): TConfig
  describe(config: TConfig): string
  /** 统一拦截入口：内外 MCP 均走此钩子。 */
  intercept?(context: CallContext, config: TConfig): GuardResult | Promise<GuardResult>
  /** 可解释试算版本：与 intercept 共用同一判定逻辑，不执行也不触发审批。 */
  explain?(context: CallContext, config: TConfig): ExplainResult | Promise<ExplainResult>
  /** @deprecated 仅在插件未实现 intercept 且上下文带 operation 时回退参与。 */
  authorize?(context: GuardContext, config: TConfig): GuardResult | Promise<GuardResult>
}
```

### 结论合并与异常隔离

`PluginHost` 依次执行所有已注册插件，按最严原则合并结论：

```text
deny  >  ask  >  allow
```

- 未实现钩子的插件跳过；
- 插件同步抛错或 Promise 拒绝会被隔离为 `deny` 并标明插件名，确保异常不会导致权限失守；
- 插件名全局唯一，重复注册直接报错。

## `policy-guard` 配置参考（v2）

插件配置保存在 `config.plugins['policy-guard']`，结构如下：

```jsonc
{
  "version": 2,
  "enabled": true,
  "defaultDecision": "ask", // 未命中规则时的结论（仅对带命令/路径的本机调用生效）
  "rules": [
    {
      "id": "ask-git-push",
      "note": "推送会改动远端仓库",
      "enabled": true,
      "match": {
        "command": "\\bgit\\s+push\\b" // 正则，忽略大小写
      },
      "decision": "ask"
    },
    {
      "id": "deny-third-party-delete",
      "match": {
        "mcp": ["docs"],
        "tool": ["delete_*"] // 支持 * / ? 通配符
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

### 判定流程

1. **总开关**：`enabled: false` 时进入「全部放行（高危）」模式，全部返回 `allow`（控制台顶部会显示高危红色警示横幅并提供一键恢复按钮）。
2. **结构检查**：`execute` 缺命令或文件操作缺目标路径直接 `deny`。
3. **目录边界前置检查**：对路径做 `realpath` 归一化（防软链逃逸）。在授权 `roots` 内放行；在 `ro` 根内写/删且开启 `enforceReadOnlyRoots` 时 `deny`；在所有根之外按 `outsideRoots` 判定。
4. **规则表匹配**：`match` 内所有非空条件为 AND 关系；取命中规则中最严一条，同档按具体度（固定 `mcp` / `tool` / `operation` / `command` / `path` 各计 1 分）与配置顺序决出。命中 `allow` 但命令包含 Shell 控制符（`; | & < > \``、`$(`）时自动升级为 `ask`。
5. **未命中兜底**：带本机细节（命令/路径）按 `defaultDecision`；外部 MCP 无本机细节时默认 `allow`。

两段式执行：网关层先执行 `pre` 阶段（MCP / 工具 / 参数），内置执行器动手前补全操作、命令、路径再执行 `settle` 阶段，由 `Pipeline` 合并为单次结论与单次审批。

### 控制台能力

- **场景规则包（Preset Rule Packs）**：支持按常见安全场景一键启用、补全或移除成组规则。
- **按 MCP 分组展示**：规则按来源自动分组，表单仅展示该 MCP 在 `capabilities.guard` 中声明支持的匹配字段；放行规则默认折叠，组头与规则行展示实时命中次数（`/api/policy/stats`）。
- **策略试算**：调用 `POST /api/policy/evaluate` 逐步展示结构检查、目录边界、规则匹配与最终结论。
- **授权目录管理**：目录清单在「系统设置 → 工作区与授权目录」统一增删改并指定默认工作区（支持 Electron 原生目录选择框），底层仍只存 `plugins['policy-guard'].roots` 一份真值；策略面板保留只读摘要与快捷跳转。

## 审批机制

当最终结论为 `ask` 时：

1. 生成 `ApprovalRequest` 并通过 `/ws` 实时推送给控制台；
2. 控制台右下角弹出实时审批卡片（可在「系统设置」开关审批提示音），也可在「权限审批」页集中处理；
3. 调用方保持挂起：点击「允许本次」继续执行，点击「拒绝」或超过 `approvalTimeoutMs`（默认 120s）则以 `isError: true` 返回并写入审计日志（含 `approvalId`）。

## 编写自定义插件

```ts
// plugins/tool-blacklist/src/index.ts
import type { CenterPlugin } from '@iss-ai/mcp-center-plugin-sdk'

interface Config {
  enabled: boolean
  blocked: string[]
}

export const toolBlacklist: CenterPlugin<Config> = {
  name: 'tool-blacklist',
  description: '按工具名黑名单拦截调用',
  version: '0.1.0',
  defaults: () => ({ enabled: true, blocked: [] }),
  normalize: (raw) => {
    const input = (raw ?? {}) as Partial<Config>
    return {
      enabled: input.enabled !== false,
      blocked: Array.isArray(input.blocked) ? input.blocked.filter((s): s is string => typeof s === 'string') : []
    }
  },
  describe: (cfg) => (cfg.enabled ? `拦截 ${cfg.blocked.length} 个工具` : '已停用'),
  intercept: (ctx, cfg) => {
    if (!cfg.enabled) return { decision: 'allow', reason: '插件已停用' }
    return cfg.blocked.includes(ctx.qualifiedTool)
      ? { decision: 'deny', reason: `工具 ${ctx.qualifiedTool} 已被禁止`, ruleId: 'blacklist' }
      : { decision: 'allow', reason: '未命中黑名单' }
  }
}
```

随后只需在 `apps/server/src/index.ts` 的 `new PluginHost([policyGuardPlugin, toolBlacklist])` 中注册即可生效，核心代码与控制台无需修改。
