import { useLLMStore } from '../llm-store'
import { wuqiaoProviderNameOf, contextCapacityOf } from '../../shared/model-utils'
import type { Attachment } from '../../components/panels/agent/attachment'
import type { AgentConversation, GoalState } from './types'
import { summarizeEngineSession } from './effects'
import { goalContinuationPrompt, decideGoalAfterRound } from './goal'

/**
 * 一轮结束后的接力。
 *
 * 优先级：本会话插话 > 本会话排队 > 其他会话排队 > 目标自动续轮。
 * 这里只做挑选与派发，不直接改消息；状态变更走 host 回调。
 */

export interface HandoffHost {
  conversations(): AgentConversation[]
  patchConversation(convId: string, updater: (c: AgentConversation) => AgentConversation): void
  dismissPending(convId: string, localId: string): void
  submit(text: string, opts: { conversationId?: string; attachments?: Attachment[] }): Promise<unknown>
}

interface PendingPick {
  localId: string
  text: string
  attachments?: Attachment[]
}

function pickPending(list: AgentConversation[], convId: string): { convId: string; entry: PendingPick } | null {
  const conv = list.find(c => c.id === convId)
  const pending = (conv?.pending || []).filter(p => !p.error)
  const steers = pending.filter(p => p.delivery === 'steer')
  const queued = pending.filter(p => p.delivery === 'queue')
  const next = steers[0] ?? queued[0]
  if (next) return { convId, entry: next }

  const other = list.find(c => c.id !== convId && c.pending?.some(p => !p.error))
  const otherNext = other?.pending?.find(p => !p.error)
  if (other && otherNext) return { convId: other.id, entry: otherNext }
  return null
}

export function runHandoff(host: HandoffHost, convId: string, acc: string): void {
  const list = host.conversations()
  const picked = pickPending(list, convId)
  if (picked) {
    host.dismissPending(picked.convId, picked.entry.localId)
    setTimeout(() => {
      void host.submit(picked.entry.text, {
        conversationId: picked.convId,
        attachments: picked.entry.attachments,
      })
    }, 0)
    return
  }

  const convGoal = list.find(c => c.id === convId)
  const goal = convGoal?.goal
  if (!goal) return

  const llm = useLLMStore.getState()
  const capModelId = convGoal.modelId ?? llm.defaultModelId
  const capModel = llm.models.find(m => m.id === capModelId)
  const capacity = capModel ? contextCapacityOf(capModel) : undefined
  const outcome = decideGoalAfterRound(goal, acc, convGoal.stats?.lastInputTokens ?? 0, capacity)

  if (outcome.kind === 'complete') {
    host.patchConversation(convId, c => ({
      ...c,
      goal: c.goal ? { ...c.goal, status: 'completed', blockedReason: undefined } : c.goal,
    }))
    return
  }

  if (outcome.kind === 'blocked') {
    host.patchConversation(convId, c => ({
      ...c,
      goal: c.goal ? { ...c.goal, status: 'blocked', blockedReason: outcome.reason } : c.goal,
    }))
    return
  }

  if (outcome.kind !== 'continue') return

  const nextRound = outcome.nextRound
  host.patchConversation(convId, c => ({
    ...c,
    goal: c.goal ? { ...c.goal, roundsRun: nextRound, blockedReason: undefined } : c.goal,
  }))

  const ocModel = capModel
    ? { providerID: wuqiaoProviderNameOf(capModel, llm.models), modelID: capModel.modelName }
    : undefined

  const fireContinuation = (): void => {
    const latest = host.conversations().find(c => c.id === convId)
    const g: GoalState | undefined = latest?.goal
    if (!g || g.status !== 'active') return
    void host.submit(goalContinuationPrompt(g, nextRound), { conversationId: convId })
  }

  if (outcome.needCompact && convGoal.wuqiaoSessionId) {
    void summarizeEngineSession(convGoal.wuqiaoSessionId, ocModel)
      .finally(() => setTimeout(fireContinuation, 0))
  } else {
    setTimeout(fireContinuation, 0)
  }
}
