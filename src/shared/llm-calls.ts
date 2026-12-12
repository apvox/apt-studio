/**
 * 模型调用记账的字段表。
 *
 * 这一份记录会从渲染层经 IPC 走到主进程再落进 llm_calls 表，两端必须对同一组字段名，
 * 所以类型放在 shared 里，谁都不必去 import 对面的目录：主进程不依赖渲染层 store，
 * 渲染层也不依赖主进程的 SQL 层。
 */
export interface LlmCallRecord {
  /** 模型配置 id */
  modelId: string
  /** 展示用模型名（配置改过名时以调用当时的名字为准） */
  modelName: string
  /** 记账用途：会话回复 / 摘要 / 其它 */
  purpose: string
  promptTokens: number
  completionTokens: number
  totalTokens: number
  durationMs: number
  success: boolean
  errorMessage?: string
  cost?: number
  /** 归属会话；缺省表示不属于任何会话（例如工具类调用） */
  conversationId?: string
}
