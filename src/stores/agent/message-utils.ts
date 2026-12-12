import type { MessagePart } from './types'
import { host } from '../../services/ipc-client'

/**
 * 有序片段的追加规则。
 *
 * 一条消息的 `parts` 可能被几十个 delta 反复重建，所以：
 *   · 同类片段（连续正文、连续思考）**合并进最后一段**，否则列表会按词膨胀；
 *   · 换类（正文→思考、正文→工具）就新起一段，这正是"交错渲染"的依据。
 *
 * 思考段不再带任何计时字段：v3 起思考行不显示秒数（用户明确否掉）。
 * 参数 `now` 保留只是为了让调用点签名不变，别再往里加 `at/doneAt`。
 */
export function appendPart(
  parts: MessagePart[] | undefined,
  k: 'text' | 'think',
  delta: string,
  _now: number = Date.now(),
): MessagePart[] {
  const next = parts ? parts.slice() : []
  const last = next[next.length - 1]
  if (last && last.k === k) {
    next[next.length - 1] = { ...last, text: last.text + delta }
  } else {
    next.push(k === 'think' ? { k: 'think', text: delta } : { k: 'text', text: delta })
  }
  return next
}

/**
 * 从某条消息起（含它）截到末尾 —— 「编辑自己发过的消息再重发」用。
 * 找不到这条就原样返回（并发下消息可能已经被删），绝不误删别的。
 */
export function cutMessagesFrom<T extends { id: string }>(messages: T[], id: string): T[] {
  const at = messages.findIndex(m => m.id === id)
  return at < 0 ? messages : messages.slice(0, at)
}

export interface RoundEndInfo {
  convId: string
  sessionId?: string
  /** 这一轮怎么结束的：正常完成 / 用户停止 / 插话打断 / 异常 */
  reason: 'completed' | 'aborted-user' | 'aborted-steer' | 'error'
  contentLength?: number
  durationMs?: number
  error?: string
}

/**
 * 每轮结束往 `~/.wuqiao/logs/agent.log` 追加一行。
 *
 * 主日志只记主进程的事（serve 启停），"聊天为什么突然停了"一个字都没有，
 * 出问题只能猜；这里补上时间、会话、结束原因、长度、耗时、错误。
 * 正文不入日志：一是隐私，二是日志会被撑大。
 *
 * 两条自我约束：
 *   · 全程吞掉自身错误 —— 日志不能反过来把应用弄崩；
 *   · 走 IPC 而不是 require('fs') —— 渲染层没有 fs，上一版就是这么静默失败的。
 */
export function logRoundEnd(info: RoundEndInfo): void {
  try {
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19)
    const line = [
      stamp,
      `conv=${info.convId.slice(0, 12)}`,
      info.sessionId ? `sid=${info.sessionId.slice(0, 16)}` : '',
      `端=${info.reason}`,
      info.contentLength != null ? `长度=${info.contentLength}` : '',
      info.durationMs != null ? `耗时=${(info.durationMs / 1000).toFixed(1)}s` : '',
      info.error ? `错误=${info.error.slice(0, 160)}` : '',
    ].filter(Boolean).join(' | ')

    void host.invoke('diag:log', 'agent.log', line).catch(() => {})
  } catch { /* 写不进去就算了 */ }
}
