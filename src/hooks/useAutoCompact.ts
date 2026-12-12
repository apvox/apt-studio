/**
 * useAutoCompact — 上下文接近上限时自动触发一次压缩总结。
 *
 * 这是功能保障，不是展示：没有它，上下文涨到 100% 时下一轮请求会撞上限报错。
 * 判据沿用 `AUTO_COMPACT_THRESHOLD` / `needsAutoCompact`；模型映射与主发送路径
 * 一致（`wuqiaoProviderNameOf`），避免压缩请求不指定模型。
 *
 * 频率控制：
 *   ① `autoCompactedRef`：本会话压过就等占用回落阈值以下再复位；
 *   ② `lastAttemptRef`：失败后至少隔 60 秒。流式期间每 80ms 重建一次 stats，
 *      没有冷却会变成每秒十几次重试。
 */
import { useEffect, useRef } from 'react'
import type { AgentConversation } from '../stores/agent-store'
import { useLLMStore } from '../stores/llm-store'
import { wuqiaoProviderNameOf, AUTO_COMPACT_THRESHOLD, needsAutoCompact } from '../shared/model-utils'
import { summarizeSession as ocSummarizeSession } from '../services/wuqiao-client'

const AUTO_COMPACT_RETRY_MS = 60_000

export function useAutoCompact(
  conversation: AgentConversation | null | undefined,
  contextWindow?: number,
): void {
  const autoCompactedRef = useRef(false)
  const lastAttemptRef = useRef(0)

  const stats = conversation?.stats
  const used = stats?.lastInputTokens ?? 0
  const capacity = contextWindow && contextWindow > 0 ? contextWindow : undefined
  const pct = capacity && used > 0 ? Math.min(100, Math.round((used / capacity) * 100)) : 0
  const sessionId = conversation?.wuqiaoSessionId
  const modelId = conversation?.modelId

  useEffect(() => {
    if (!stats || stats.rounds === 0) return
    if (!capacity || used <= 0) return
    if (!sessionId) return
    if (!needsAutoCompact(used, capacity, AUTO_COMPACT_THRESHOLD)) {
      autoCompactedRef.current = false
      return
    }
    if (autoCompactedRef.current) return
    const now = Date.now()
    if (now - lastAttemptRef.current < AUTO_COMPACT_RETRY_MS) return
    lastAttemptRef.current = now
    autoCompactedRef.current = true

    const llm = useLLMStore.getState()
    const effId = modelId ?? llm.defaultModelId
    const cur = effId ? llm.models.find(m => m.id === effId) : undefined
    const model = cur
      ? { providerID: wuqiaoProviderNameOf(cur, llm.models), modelID: cur.modelName }
      : undefined

    console.log(
      `[上下文压缩] 已用 ${pct}%（${used} / ${capacity}），自动触发一次总结`
      + ` · model=${model ? model.providerID + '/' + model.modelID : '（未指定——wuqiao 自行决定）'}`,
    )
    void ocSummarizeSession(sessionId, model).then((r: { success: boolean; error?: string }) => {
      if (!r.success) {
        // 静默失败会让用户以为压过了，下一轮直接撞上限报错
        console.warn('[上下文压缩] 触发失败：', r.error)
        autoCompactedRef.current = false
      }
    })
  }, [stats, pct, capacity, used, sessionId, modelId])
}
