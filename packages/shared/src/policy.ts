/** 与本机执行、策略判定共用的最小枚举；插件契约在 plugin-sdk 里再导出。 */
export type Operation = 'read' | 'write' | 'delete' | 'execute'

export type Decision = 'allow' | 'ask' | 'deny'

export interface DecisionResult {
  decision: Decision
  reason: string
  ruleId?: string
}

export const DECISION_WEIGHT: Record<Decision, number> = { deny: 0, ask: 1, allow: 2 }
