import { useLLMStore } from '../llm-store'
import { useProjectStore } from '../project-store'
import {
  wuqiaoProviderNameOf, clampThinkingLevel, getSupportedThinkingLevels,
  suggestEffortForInput, lowerEffortOneStep, thinkingLevelLabel,
} from '../../shared/model-utils'
import type { Attachment } from '../../components/panels/agent/attachment'
import type { PermissionMode } from '../../components/panels/agent/permission-presets'
import type { AgentConversation, AgentMessage, MessagePart, PendingQuestion, PendingPermission } from './types'
import {
  ensureServe, createEngineSession, applyEnginePermission, sendEngineMessage,
  subscribeEngineEvents, sessionIsGone, relayBlockReason, recordLlmCall,
  readWriteProgress,
} from './effects'
import { buildAgentContextBlocks, buildContextRecap } from './context-blocks'
import { createEventHandler, parseTodos } from './event-handlers'
import { logRoundEnd } from './message-utils'
import {
  startRuntime, currentRuntime, endRuntime, clearRuntimeTimers,
  takeAbortTrace, abortReason, clearAbortReason,
  type RoundRuntime, type ToolEntry,
} from './round-context'


/* eslint-disable @typescript-eslint/no-explicit-any -- 引擎返回结构动态，按字段收窄 */

const SESSION_IDLE_TIMEOUT_MS = 10_000

/** store 对一轮编排提供的反向通道；runner 不直接碰 zustand */
export interface RoundHost {
  conversation(convId: string): AgentConversation | undefined
  patchMessage(convId: string, msgId: string, updater: (m: AgentMessage) => AgentMessage): void
  patchConversation(convId: string, updater: (c: AgentConversation) => AgentConversation): void
  setPendingQuestion(q: PendingQuestion): void
  setPendingPermission(p: PendingPermission): void
  globalEffort(): string
  globalPermissionMode(): PermissionMode
  projectRoot(): string
  /** 首个增量到达：preparing → streaming */
  markStreaming(): void
  /** POST 已返回：streaming/preparing → settling */
  markSettling(): void
  /** 收敛后的思考档回写全局设置（只在模型不支持手选档时） */
  persistEffort(level: string): void
  /** 节流落盘 / 收尾强制落盘 */
  schedulePersist(): void
  flushPersist(): void
  /** 一轮结束后的接力：排队/插话优先，其次目标续轮 */
  handoffAfterRound(convId: string, acc: string): void
}

export interface RoundParams {
  convId: string
  assistantMsgId: string
  text: string
  attachments?: Attachment[]
}

export interface RoundOutcome {
  aborted: boolean
}

/** 上一轮被中止后，下一条提交前先等引擎会话空闲；等不到才清空 sessionId 走重建 */
export async function reconcileAbortedSession(host: RoundHost, conv: AgentConversation): Promise<void> {
  const trace = takeAbortTrace()
  if (!trace.aborted || (trace.convId && trace.convId !== conv.id)) return
  const abortedSid = conv.wuqiaoSessionId
  if (!abortedSid) return
  const idle = await waitIdle(abortedSid)
  if (idle) {
    console.log('[Agent] 上一轮被中止的会话已空闲 —— 继续用它（上下文保留）')
  } else {
    console.warn(`[Agent] 会话 ${SESSION_IDLE_TIMEOUT_MS}ms 内没回到空闲，退到重建会话（会用本地记录补上下文）`)
    host.patchConversation(conv.id, c => ({ ...c, wuqiaoSessionId: undefined }))
  }
}

async function waitIdle(sessionId: string): Promise<boolean> {
  const { waitEngineIdle } = await import('./effects')
  return waitEngineIdle(sessionId, SESSION_IDLE_TIMEOUT_MS)
}

/** 跑完整一轮：建会话 → 订阅事件 → 发送 → 收尾对齐。异常向上抛，由提交方落错误提示 */
export async function runRound(host: RoundHost, params: RoundParams): Promise<RoundOutcome> {
  const { convId, assistantMsgId, attachments } = params
  let text = params.text
  const rt = startRuntime(convId, assistantMsgId)
  const roundStart = Date.now()

  const projectPath = host.projectRoot()
  await ensureServe(projectPath)

  const conv = host.conversation(convId)
  if (!conv) throw new Error('会话不存在')

  let sessionId: string = conv.wuqiaoSessionId ?? ''
  const startedFreshSession = !sessionId

  const createEngineSessionBound = async (): Promise<string> => {
    const freshId = await createEngineSession(conv.title || undefined)
    const live = host.conversation(convId)
    const mode = live?.permissionMode ?? host.globalPermissionMode()
    const perm = await applyEnginePermission(freshId, mode)
    host.patchConversation(convId, c => ({
      ...c,
      wuqiaoSessionId: freshId,
      permissionMode: mode,
      permissionError: perm.success ? undefined : perm.error,
    }))
    return freshId
  }
  if (!sessionId) sessionId = await createEngineSessionBound()

  // 新建引擎会话：把本地最近上下文补进这一条 prompt（不进界面记录）
  if (startedFreshSession && conv.messages.length > 2) {
    try {
      const recap = buildContextRecap(conv.messages.slice(0, -2))
      if (recap) text = recap + text
    } catch (e) {
      console.warn('[Agent] 补上下文失败（不影响发送）:', e)
    }
  }

  // 装配工作区上下文，并把注入清单挂到最后一条用户消息上
  const ctxBuilt = buildAgentContextBlocks(text)
  text = ctxBuilt.body
  if (ctxBuilt.blocks.length > 0) {
    host.patchConversation(convId, c => {
      const idx = c.messages.map(m => m.role).lastIndexOf('user')
      if (idx < 0) return c
      return {
        ...c,
        messages: c.messages.map((m, i) => (i === idx ? { ...m, contextBlocks: ctxBuilt.blocks } : m)),
      }
    })
  }

  // 模型与思考档解析：状态必须等于实际发出去的值
  const llmStore = useLLMStore.getState()
  const effectiveModelId = conv.modelId ?? llmStore.defaultModelId
  const curModel = effectiveModelId ? llmStore.models.find(m => m.id === effectiveModelId) : undefined
  const wuqiaoProvider = curModel ? wuqiaoProviderNameOf(curModel, llmStore.models) : undefined
  const manualEffort = host.globalEffort() || 'high'
  const supported = curModel ? getSupportedThinkingLevels(curModel) : []
  const autoHint = suggestEffortForInput(text, supported)
  const autoEffort = autoHint.matched ? lowerEffortOneStep(manualEffort, supported) : undefined
  const effort = autoEffort ?? manualEffort
  const wantVariant = curModel ? clampThinkingLevel(curModel, effort) : undefined
  if (curModel && wantVariant && wantVariant !== manualEffort) {
    host.persistEffort(wantVariant)
  }
  const wuqiaoModel = wuqiaoProvider && curModel?.modelName
    ? { providerID: wuqiaoProvider, modelID: curModel.modelName, ...(wantVariant ? { variant: wantVariant } : {}) }
    : undefined

  const handler = createEventHandler(rt, {
    patchAssistant: updater => host.patchMessage(convId, rt.assistantMsgId, updater),
    markStreaming: () => host.markStreaming(),
    setPendingQuestion: q => host.setPendingQuestion(q),
    setPendingPermission: p => host.setPendingPermission(p),
    captureTodos: (cid, args) => captureTodos(host, cid, args),
    startProgressPoll: toolId => startProgressPoll(host, rt, toolId),
    stopProgressPoll: toolId => stopProgressPoll(rt, toolId),
    projectRoot: () => host.projectRoot(),
    globalEffort: () => host.globalEffort(),
  }, () => sessionId)
  const unsubscribe = subscribeEngineEvents(handler)

  /* 活动行不挂 ticker：秒数已移除，1s 定时器只剩"每秒重渲染一次整条消息"的成本。
   * 活动行由 event-handlers 在工具开始时写一次静态文案（`正在调用 X`）。 */

  const roundInfo: Record<string, any> = {}
  let msg: any

  try {
    const sendOnce = (payload: string) =>
      sendEngineMessage(sessionId, payload, rt.abort.signal, wuqiaoModel, attachments)

    try {
      msg = await sendOnce(text)
    } catch (e) {
      if (!sessionIsGone(e) || rt.abort.signal.aborted) throw e
      // 引擎会话已失效：重建会话、补本地上下文后重发一次
      console.warn('[Agent] 引擎里没有这个会话了 —— 新建会话并把本地上下文补进去后重发')
      sessionId = await createEngineSessionBound()
      const live = host.conversation(convId)
      const history = (live?.messages ?? conv.messages).slice(0, -2)
      let replay = text
      if (history.length > 0) {
        try {
          const recap = buildContextRecap(history)
          if (recap) replay = recap + text
        } catch { /* 补上下文失败也不能拖死这次重发 */ }
      }
      msg = await sendOnce(replay)
    }

    // 中转风控间歇性出现：明确文案只重试一次，等 1.8s 避开风控窗口
    if (relayBlockReason(msg?.info) && !rt.abort.signal.aborted) {
      console.warn('[wuqiao] 中转风控拦截，1.8s 后重试一次')
      await new Promise(r => setTimeout(r, 1800))
      if (!rt.abort.signal.aborted) msg = await sendOnce(text)
    }

    Object.assign(roundInfo, msg?.info || {})
    host.markSettling()
    const stillBlocked = relayBlockReason(roundInfo)
    if (stillBlocked) throw new Error(stillBlocked)
    rt.finalParts.push(...(msg.parts || []))

    logRoundEnd({
      convId, sessionId, reason: 'completed',
      contentLength: (msg.parts || []).filter((p: any) => p.type === 'text')
        .reduce((n: number, p: any) => n + String(p.text || '').length, 0),
      durationMs: Date.now() - roundStart,
    })

    const info2 = msg?.info || {}
    const tokens2 = (info2.tokens as { input?: number; output?: number; total?: number; cache?: { read?: number; write?: number } }) || {}
    recordLlmCall({
      modelId: info2.modelID || conv.modelId || '',
      modelName: info2.modelID || 'wuqiao',
      purpose: 'agent',
      promptTokens: tokens2.input || 0,
      completionTokens: tokens2.output || 0,
      totalTokens: tokens2.total || 0,
      durationMs: Date.now() - roundStart,
      success: true,
      cost: typeof info2.cost === 'number' ? info2.cost : undefined,
      conversationId: convId,
    })

    accumulateStats(host, convId, rt, roundStart, tokens2)
  } catch (e: any) {
    const convNow = host.conversation(convId)
    recordLlmCall({
      modelId: convNow?.modelId || '',
      modelName: 'wuqiao',
      purpose: 'agent',
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      durationMs: Date.now() - roundStart,
      success: false,
      errorMessage: e?.name === 'AbortError' ? 'interrupted（用户停止）' : (e?.message ? String(e.message).slice(0, 200) : String(e)),
      conversationId: convId,
    })

    if (e?.name === 'AbortError') {
      const fromSteer = abortReason() === 'steer'
      clearAbortReason()
      logRoundEnd({ convId, sessionId, reason: fromSteer ? 'aborted-steer' : 'aborted-user', durationMs: Date.now() - roundStart })
      host.patchMessage(convId, rt.assistantMsgId, m => ({
        ...m,
        streaming: false,
        thinking: false,
        content: m.content,
        // 中止前已经落盘的改动仍然算数：照实汇报，别让作者以为什么都没改
        artifacts: rt.artifacts.length ? rt.artifacts : m.artifacts,
        toolCalls: fromSteer
          ? (m.toolCalls || [])
          : (m.toolCalls || []).map(t =>
              t.status === 'running' || t.status === 'pending'
                ? { ...t, status: 'interrupted' as const }
                : t,
            ),
      }))
      return { aborted: true }
    }
    logRoundEnd({
      convId, sessionId, reason: 'error', durationMs: Date.now() - roundStart,
      error: e?.message ? String(e.message) : String(e),
    })
    // 抛给提交方写错误提示之前，先把已经落盘的产物挂上：
    // 出错的轮次同样要交代"哪些文件其实已经改了"。
    if (rt.artifacts.length) {
      host.patchMessage(convId, rt.assistantMsgId, m => ({ ...m, artifacts: rt.artifacts }))
    }
    throw e
  } finally {
    unsubscribe()
    if (currentRuntime() === rt) endRuntime(rt)
    clearRuntimeTimers(rt)
    host.handoffAfterRound(convId, rt.acc)
  }

  settleMessage(host, convId, rt, roundInfo, host.globalEffort() || 'high')
  return { aborted: false }
}

// ===== 内部件 =====

function captureTodos(host: RoundHost, convId: string, args: unknown): void {
  const todos = parseTodos(args)
  if (todos.length === 0) return
  host.patchConversation(convId, c => ({ ...c, todos }))
}

function startProgressPoll(host: RoundHost, rt: RoundRuntime, toolId: string): void {
  stopProgressPoll(rt, toolId)
  const project = useProjectStore.getState().currentProject
  if (!project) return
  const progressFile = `${project.path.replace(/\\/g, '/')}/章节内容/.writing-progress.json`
  const poller = setInterval(async () => {
    const p = await readWriteProgress(progressFile)
    if (p) {
      host.patchMessage(rt.convId, rt.assistantMsgId, m => ({
        ...m,
        toolCalls: (m.toolCalls || []).map(t =>
          t.id === toolId ? { ...t, progressLabel: `正在写章… 已写 ${p.written} 字（目标 ${p.target ?? '?'}）` } : t,
        ),
      }))
    }
  }, 1000)
  rt.pollers.set(toolId, poller)
}

function stopProgressPoll(rt: RoundRuntime, toolId: string): void {
  const it = rt.pollers.get(toolId)
  if (it) { clearInterval(it); rt.pollers.delete(toolId) }
}

function accumulateStats(
  host: RoundHost, convId: string, rt: RoundRuntime, roundStart: number,
  tokens2: { input?: number; output?: number; total?: number; cache?: { read?: number; write?: number } },
): void {
  const completedAt = Date.now()
  const outputTokens = Number(tokens2.output) || 0
  const uncachedInput = Number(tokens2.input) || 0
  const cacheRead = Number(tokens2.cache?.read) || 0
  const cacheWrite = Number(tokens2.cache?.write) || 0
  const fullInput = uncachedInput + cacheRead + cacheWrite
  const ttft = rt.firstTokenAt ? Math.max(0, rt.firstTokenAt - roundStart) : 0
  const decodeMs = rt.firstTokenAt ? Math.max(0, completedAt - rt.firstTokenAt) : 0

  if (outputTokens <= 0 && fullInput <= 0) return

  host.patchMessage(convId, rt.assistantMsgId, m => ({
    ...m,
    turnUsage: { input: fullInput, cached: cacheRead, output: outputTokens, decodeMs, ttftMs: ttft },
  }))

  host.patchConversation(convId, c => {
    const s = c.stats ?? {
      rounds: 0, decodeTokens: 0, decodeMs: 0, ttftMs: 0, ttftRounds: 0, steps: 0,
      totalMs: 0, toolMs: 0, inputTokens: 0, cachedTokens: 0, lastInputTokens: 0,
    }
    return {
      ...c,
      stats: {
        rounds: s.rounds + 1,
        decodeTokens: s.decodeTokens + outputTokens,
        decodeMs: s.decodeMs + decodeMs,
        ttftMs: s.ttftMs + ttft,
        ttftRounds: s.ttftRounds + (ttft > 0 ? 1 : 0),
        steps: s.steps + rt.stepCount,
        totalMs: (s.totalMs ?? 0) + (completedAt - roundStart),
        toolMs: (s.toolMs ?? 0) + rt.toolMsAcc,
        inputTokens: s.inputTokens + fullInput,
        cachedTokens: s.cachedTokens + cacheRead,
        lastInputTokens: fullInput || s.lastInputTokens,
      },
    }
  })
  rt.toolMsAcc = 0
  rt.toolStartAt.clear()
}

/** 收尾对齐：拿 POST 返回的完整 parts 重建片段，空回复写成可操作的错误提示 */
function settleMessage(
  host: RoundHost, convId: string, rt: RoundRuntime,
  roundInfo: Record<string, any>, usedEffort: string,
): void {
  const textParts = rt.finalParts
    .filter((p: any) => p.type === 'text')
    .map((p: any) => p.text)
    .join('')
  const toolParts = rt.finalParts.filter((p: any) => p.type === 'tool')

  const toolCalls = Array.from(rt.toolSeen.values()).map((t: ToolEntry) => {
    const fp = toolParts.find((p: any) => p.id === t.id || p.callID === t.id)
    if (fp) return {
      id: fp.id || t.id,
      toolName: fp.tool?.toolName || t.toolName,
      arguments: fp.tool?.input || t.arguments,
      status: 'completed' as const,
    }
    if (t.status === 'running') return { ...t, status: 'completed' as const }
    return t
  })

  const gotText = !!((textParts && textParts.trim()) || (rt.acc && rt.acc.trim()))
  const gotTools = toolCalls.length > 0 || toolParts.length > 0

  let finalContent: string = rt.acc.length >= textParts.length ? rt.acc : textParts
  let isErrorReply = false

  if (!gotText && !gotTools) {
    const engineError = relayBlockReason(roundInfo)
      || (typeof roundInfo?.error?.message === 'string' ? roundInfo.error.message : '')
    console.error('[wuqiao][空回复] 本轮无文字无工具。variant=', usedEffort,
      ' model=', host.conversation(convId)?.modelId,
      ' error=', engineError || '(无)',
      ' rawParts=', JSON.stringify(rt.finalParts || []).slice(0, 800))
    finalContent = engineError
      ? [
          '这一轮没有收到任何回复内容。',
          '',
          `引擎返回的错误：${engineError}`,
          '',
          '这是请求被上游或引擎明确拒绝，不是「模型只思考、正文留空」。按上面的错误处理后再发。',
        ].join('\n')
      : [
          '这一轮没有收到任何回复内容。',
          '',
          '可能是：',
          `1. 推理等级为「${thinkingLevelLabel(usedEffort)}」时模型只返回了思考、正文留空——wuqiao 已知问题 issue #28955，界面就渲染成空白。`,
          '   → 点开模型名旁边那个菜单，把「推理等级」降到 low 或 off 再发一次。这是最常见的成因。',
          '2. 上游接口拒绝或超时，但错误没能传到界面。',
          '3. 这轮只有工具调用没有文字（但你也没看到工具卡片，所以不太像）。',
          '',
          '原始返回已打到控制台（搜 [wuqiao][空回复]），模型调用面板里也有这一轮的 token 记录。',
        ].join('\n')
    isErrorReply = true
  }

  const partsTextLen = (arr: MessagePart[] | undefined): number =>
    (arr || []).reduce((n, p) => (p.k === 'text' || p.k === 'think' ? n + p.text.length : n), 0)

  const rebuiltParts: MessagePart[] = []
  for (const p of rt.finalParts) {
    if (!p || typeof p !== 'object') continue
    if (p.type === 'text') {
      const tx = typeof p.text === 'string' ? p.text : ''
      if (!tx) continue
      const last = rebuiltParts[rebuiltParts.length - 1]
      if (last && last.k === 'text') rebuiltParts[rebuiltParts.length - 1] = { k: 'text', text: last.text + tx }
      else rebuiltParts.push({ k: 'text', text: tx })
    } else if (p.type === 'reasoning') {
      if (usedEffort === 'off') continue
      const tx = typeof p.text === 'string' ? p.text : ''
      if (!tx.trim()) continue
      const last = rebuiltParts[rebuiltParts.length - 1]
      if (last && last.k === 'think') rebuiltParts[rebuiltParts.length - 1] = { k: 'think', text: last.text + tx }
      else rebuiltParts.push({ k: 'think', text: tx })
    } else if (p.type === 'tool') {
      const id = String(p.callID || p.id || '')
      if (!id || !rt.toolSeen.has(id)) continue
      rebuiltParts.push({ k: 'tool', id })
    }
  }

  host.patchMessage(convId, rt.assistantMsgId, m => ({
    ...m,
    streaming: false,
    thinking: false,
    content: finalContent,
    parts: Boolean(rebuiltParts.length) && partsTextLen(rebuiltParts) > partsTextLen(m.parts)
      ? rebuiltParts
      : m.parts,
    isError: isErrorReply || undefined,
    activity: '',
    stepCount: rt.stepCount,
    lastActiveAt: Date.now(),
    thinkingContent: m.thinkingContent || rt.thinkingAcc || undefined,
    // 产物：整轮结束后一次汇报。运行中不写，收尾才写（见 round-context 的 `artifacts`）
    artifacts: rt.artifacts.length ? rt.artifacts : m.artifacts,
    toolCalls: toolCalls.length ? toolCalls : toolParts.map((p: any, i: number) => ({
      id: p.id || `oc-${i}`, toolName: p.tool?.toolName || 'tool', arguments: p.tool?.input || {}, status: 'completed' as const,
    })),
  }))
}
