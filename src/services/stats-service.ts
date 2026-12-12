/**
 * LLM 调用记账（写入侧）。
 *
 * 只有三条写入路径，对应三个明确的用户动作：一轮对话结束、删掉一个会话、清空所有会话。
 * 读取侧（模型调用面板）已随功能下线，因此这里没有查询函数——留着查询入口只会让
 * "谁在读这张表"变成一个需要考古的问题。
 *
 * 记账失败一律吞掉：写统计不是主流程，不该因为一次写盘失败打断对话。
 */
import type { LlmCallRecord } from '../shared/llm-calls'
import { host } from './ipc-client'

/** 记录一次模型调用 */
export async function logLLMCall(call: LlmCallRecord): Promise<void> {
  try {
    await host.invoke('db:log-llm-call', call)
  } catch {
    // 统计失败不影响主流程
  }
}

/** 删会话时清掉该会话的调用记录，避免"对话删了历史调用还在" */
export async function deleteLLMCallsByConversation(conversationId: string): Promise<void> {
  try {
    await host.invoke('db:delete-llm-calls', conversationId)
  } catch {
    // 清理失败不影响主流程
  }
}

/** 清空全部调用记录：与"清空所有对话"同步，否则 token 统计会留着上一批对话的账 */
export async function clearAllLLMCalls(): Promise<void> {
  try {
    await host.invoke('db:delete-llm-calls')
  } catch {
    // 清理失败不影响主流程
  }
}
