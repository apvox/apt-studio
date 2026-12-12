import type { AgentConversation, AgentMessage, PendingSubmission } from './types'
import { cutMessagesFrom } from './message-utils'

/**
 * 会话记录的纯数据变更。
 *
 * 这里只做"数组进、数组出"的映射：不读 localStorage、不调引擎、不碰定时器。
 * store 动作与轮次收尾都从这里取变更规则，避免同一份"改某条会话/某条消息"的
 * 映射在多处各写一份后走散。
 */

export function findConversation(list: AgentConversation[], convId: string): AgentConversation | undefined {
  return list.find(c => c.id === convId)
}

export function patchConversation(
  list: AgentConversation[],
  convId: string,
  updater: (conv: AgentConversation) => AgentConversation,
): AgentConversation[] {
  return list.map(c => (c.id === convId ? updater(c) : c))
}

export function patchMessage(
  list: AgentConversation[],
  convId: string,
  msgId: string,
  updater: (msg: AgentMessage) => AgentMessage,
): AgentConversation[] {
  return patchConversation(list, convId, c => ({
    ...c,
    messages: c.messages.map(m => (m.id === msgId ? updater(m) : m)),
  }))
}

/** 把用户消息与占位助手消息一起挂到会话尾部，并刷新标题与时间戳 */
export function appendTurn(
  list: AgentConversation[],
  convId: string,
  userMsg: AgentMessage,
  assistantMsg: AgentMessage,
  title: string,
): AgentConversation[] {
  return patchConversation(list, convId, c => ({
    ...c,
    title,
    messages: [...c.messages, userMsg, assistantMsg],
    updatedAt: Date.now(),
  }))
}

export function removeMessage(list: AgentConversation[], convId: string, msgId: string): AgentConversation[] {
  return patchConversation(list, convId, c => ({
    ...c,
    messages: c.messages.filter(m => m.id !== msgId),
    updatedAt: Date.now(),
  }))
}

/** 编辑重发：从指定消息起（含它）截到会话末尾；找不到就原样返回 */
export function truncateFromMessage(list: AgentConversation[], convId: string, msgId: string): AgentConversation[] {
  return patchConversation(list, convId, c => ({
    ...c,
    messages: cutMessagesFrom(c.messages, msgId),
    updatedAt: Date.now(),
  }))
}

export function appendPending(list: AgentConversation[], convId: string, entry: PendingSubmission): AgentConversation[] {
  return patchConversation(list, convId, c => ({
    ...c,
    pending: [...(c.pending || []), entry],
  }))
}

export function dismissPending(list: AgentConversation[], convId: string, localId: string): AgentConversation[] {
  return patchConversation(list, convId, c => ({
    ...c,
    pending: (c.pending || []).filter(p => p.localId !== localId),
  }))
}
