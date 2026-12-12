/**
 * llm_calls 表的数据访问：模型调用记账、统计聚合、按会话清理。
 * 本文件只做 SQL 执行与行 / 对象映射，不含业务判断。
 */
import { getProjectDb } from '../database'
import type { LlmCallRecord } from '../../src/shared/llm-calls'

export type { LlmCallRecord }

/** 调用次数：SQL 按行聚合成一个计数 */
export interface LlmCallCount {
  totalCalls: number
}

/** 用量 token 拆分：总量、提示侧、补全侧，与聚合列一一对应 */
export interface LlmTokenTotals {
  totalTokens: number
  totalPromptTokens: number
  totalCompletionTokens: number
}

/** 记账统计：次数、token 拆分、累计成本三段各自独立，后续加指标只动对应一段 */
export interface LlmCallStats extends LlmCallCount, LlmTokenTotals {
  totalCost: number
}

const EMPTY_STATS: LlmCallStats = {
  totalCalls: 0,
  totalTokens: 0,
  totalPromptTokens: 0,
  totalCompletionTokens: 0,
  totalCost: 0,
}

const INSERT_CALL = `
  INSERT INTO llm_calls (
    model_id, model_name, purpose, prompt_tokens, completion_tokens,
    total_tokens, duration_ms, success, error_message, cost, conversation_id
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`

/** 统计只算成功调用；空集合计用 COALESCE 兜底成 0，避免上游读到 null */
const SELECT_STATS = `
  SELECT
    COUNT(*) AS totalCalls,
    COALESCE(SUM(total_tokens), 0) AS totalTokens,
    COALESCE(SUM(prompt_tokens), 0) AS totalPromptTokens,
    COALESCE(SUM(completion_tokens), 0) AS totalCompletionTokens,
    COALESCE(SUM(cost), 0) AS totalCost
  FROM llm_calls
  WHERE success = 1
`

const SELECT_HISTORY = `
  SELECT id, model_name AS modelName, purpose,
    prompt_tokens AS promptTokens, completion_tokens AS completionTokens,
    total_tokens AS totalTokens, duration_ms AS durationMs,
    success, cost, conversation_id AS conversationId, created_at AS createdAt
  FROM llm_calls
  ORDER BY id DESC
  LIMIT ?
`

export class LLMHistoryRepository {
  static logCall(call: LlmCallRecord): void {
    const db = getProjectDb()
    if (!db) return

    db.prepare(INSERT_CALL).run(
      call.modelId,
      call.modelName,
      call.purpose,
      call.promptTokens,
      call.completionTokens,
      call.totalTokens,
      call.durationMs,
      call.success ? 1 : 0,
      call.errorMessage ?? '',
      call.cost ?? 0,
      call.conversationId ?? '',
    )
  }

  static getStats(): LlmCallStats {
    const db = getProjectDb()
    if (!db) return { ...EMPTY_STATS }
    return db.prepare(SELECT_STATS).get() as LlmCallStats
  }

  static getHistory(limit = 50): unknown[] {
    const db = getProjectDb()
    if (!db) return []
    return db.prepare(SELECT_HISTORY).all(limit)
  }

  /** 删对话时一起删掉这轮调用的记录 */
  static deleteByConversation(conversationId: string): void {
    if (!conversationId) return
    getProjectDb()?.prepare('DELETE FROM llm_calls WHERE conversation_id = ?').run(conversationId)
  }

  /** 清空所有对话时一并清掉调用记录，避免对话没了统计还留着 */
  static deleteAll(): void {
    getProjectDb()?.prepare('DELETE FROM llm_calls').run()
  }
}
