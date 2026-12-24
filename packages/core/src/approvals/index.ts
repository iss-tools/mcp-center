import crypto from 'node:crypto'
import type { ApprovalRequest, PrincipalSummary } from '@iss-ai/mcp-center-shared'

export interface ApprovalInput {
  tool: string
  operation: ApprovalRequest['operation']
  serverId?: string
  cwd: string
  reason: string
  command?: string
  targetPath?: string
  arguments?: Record<string, unknown>
  ruleId?: string
  clientSource?: 'local' | 'remote'
  sessionId?: string
  principal?: PrincipalSummary
}

interface PendingApproval {
  request: ApprovalRequest
  resolve: (allowed: boolean) => void
  timer: NodeJS.Timeout
}

/** 人工审批队列：策略给出 `ask` 时挂起调用，等控制台点允许或拒绝。 */
export class ApprovalQueue {
  private pending = new Map<string, PendingApproval>()
  private history: ApprovalRequest[] = []
  private createListeners = new Set<(request: ApprovalRequest) => void>()
  private resolveListeners = new Set<(request: ApprovalRequest) => void>()

  request(input: ApprovalInput, timeoutMs: number): { approval: ApprovalRequest; wait: Promise<boolean> } {
    const id = crypto.randomUUID()
    const now = Date.now()
    const approval: ApprovalRequest = {
      id,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + timeoutMs).toISOString(),
      status: 'pending',
      tool: input.tool,
      operation: input.operation,
      serverId: input.serverId,
      cwd: input.cwd,
      command: input.command,
      targetPath: input.targetPath,
      arguments: input.arguments,
      reason: input.reason,
      ruleId: input.ruleId,
      clientSource: input.clientSource,
      sessionId: input.sessionId,
      principal: input.principal
    }

    const wait = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.finish(id, 'expired')
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, { request: approval, resolve, timer })
    })

    for (const listener of this.createListeners) {
      try {
        listener(approval)
      } catch {
        // ignore listener failures
      }
    }

    return { approval, wait }
  }

  get(id: string): ApprovalRequest | undefined {
    return this.pending.get(id)?.request
  }

  resolve(id: string, allowed: boolean): ApprovalRequest | null {
    return this.finish(id, allowed ? 'allowed' : 'denied')
  }

  pendingList(): ApprovalRequest[] {
    return [...this.pending.values()].map((item) => item.request)
  }

  historyList(limit = 30): ApprovalRequest[] {
    return this.history.slice(-Math.max(1, limit)).reverse()
  }

  count(): number {
    return this.pending.size
  }

  onRequest(listener: (request: ApprovalRequest) => void): () => void {
    this.createListeners.add(listener)
    return () => this.createListeners.delete(listener)
  }

  onResolved(listener: (request: ApprovalRequest) => void): () => void {
    this.resolveListeners.add(listener)
    return () => this.resolveListeners.delete(listener)
  }

  private finish(id: string, status: 'allowed' | 'denied' | 'expired'): ApprovalRequest | null {
    const item = this.pending.get(id)
    if (!item) return null

    clearTimeout(item.timer)
    this.pending.delete(id)
    item.request.status = status
    this.history.push(item.request)
    if (this.history.length > 60) this.history.splice(0, this.history.length - 60)

    item.resolve(status === 'allowed')

    for (const listener of this.resolveListeners) {
      try {
        listener(item.request)
      } catch {
        // ignore listener failures
      }
    }

    return item.request
  }
}
