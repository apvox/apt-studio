import type { MessagePart } from './types'
import type { ToolArtifact } from '../../services/agent/tool-registry'

/**
 * 一轮对话的运行时账本。
 *
 * 一轮里反复重建的累加器（正文、思考、有序片段、工具表、耗时、节流闸门）
 * 都挂在这个对象上；轮次结束随对象一起丢弃，不进 zustand state。
 * 模块级只留一个"当前轮"指针，中止与收尾都靠它定位，不再散着几个闭包标记互相印证。
 */

export interface ToolEntry {
  id: string
  toolName: string
  arguments: Record<string, unknown>
  status: 'pending' | 'running' | 'completed' | 'failed' | 'interrupted'
  result?: string
  progressLabel?: string
  progressOutput?: string
}

export interface RoundRuntime {
  convId: string
  /** 本轮占位助手消息的 id；补丁按它定位，不与会话 id 混用 */
  assistantMsgId: string
  abort: AbortController
  abortReason: 'user' | 'steer'

  /** 正文累加器；有序片段保留发生顺序，供交错渲染 */
  acc: string
  thinkingAcc: string
  parts: MessagePart[]
  toolSeen: Map<string, ToolEntry>
  /** 工具耗时累计：只喂轮次统计（round stats），**不参与任何界面文案** */
  toolStartAt: Map<string, number>
  toolMsAcc: number
  stepCount: number
  firstTokenAt: number
  lastActiveAt: number
  activity: string
  reasonPartIds: Set<string>
  /** POST 返回的完整 parts，收尾对齐用 */
  finalParts: any[]
  /**
   * 本轮写过的文件（收尾时一次性写进消息的 artifacts）。
   *
   * 界面在运行中不渲染产物卡（见 AgentMessage 的 !streaming 判断）：
   * 边跑边插会把"正在读文件"和"已经改了什么"混在一起。数据同时挂在消息上，
   * 是为了进程被关掉时不丢这一轮的账。
   */
  artifacts: ToolArtifact[]

  deltaTimer: ReturnType<typeof setTimeout> | null
  lastDeltaFlush: number
  lastReasoningFlush: number

  pollers: Map<string, ReturnType<typeof setInterval>>
}

let current: RoundRuntime | null = null

export function startRuntime(convId: string, assistantMsgId: string): RoundRuntime {
  const rt: RoundRuntime = {
    convId,
    assistantMsgId,
    abort: new AbortController(),
    abortReason: 'user',
    acc: '',
    thinkingAcc: '',
    parts: [],
    toolSeen: new Map(),
    toolStartAt: new Map(),
    toolMsAcc: 0,
    stepCount: 0,
    firstTokenAt: 0,
    lastActiveAt: Date.now(),
    activity: '',
    reasonPartIds: new Set(),
    finalParts: [],
    artifacts: [],
    deltaTimer: null,
    lastDeltaFlush: 0,
    lastReasoningFlush: 0,
    pollers: new Map(),
  }
  current = rt
  return rt
}

export function currentRuntime(): RoundRuntime | null {
  return current
}

/** 收尾时解绑指针；只清自己那一轮，避免后一轮的控制器被前一轮 finally 抹掉 */
export function endRuntime(rt: RoundRuntime): void {
  if (current === rt) current = null
}

export function clearRuntimeTimers(rt: RoundRuntime): void {
  if (rt.deltaTimer) { clearTimeout(rt.deltaTimer); rt.deltaTimer = null }
  for (const it of rt.pollers.values()) clearInterval(it)
  rt.pollers.clear()
}

// ===== 跨轮的中止痕迹 =====
// 中止发生在一轮里，下一条提交前要据此确认引擎会话空闲；
// 它不属于某一轮的账本，单独记在这里。

const trace = {
  aborted: false,
  convId: null as string | null,
  reason: 'user' as 'user' | 'steer',
}

export function noteAbort(convId: string | null, reason: 'user' | 'steer'): void {
  trace.aborted = true
  trace.convId = convId
  trace.reason = reason
}

/** 读走"上一轮被中止"的痕迹并复位；reason 由轮次 catch 读完再清 */
export function takeAbortTrace(): { aborted: boolean; convId: string | null } {
  const snap = { aborted: trace.aborted, convId: trace.convId }
  trace.aborted = false
  trace.convId = null
  return snap
}

export function abortReason(): 'user' | 'steer' {
  return trace.reason
}

export function clearAbortReason(): void {
  trace.reason = 'user'
}
