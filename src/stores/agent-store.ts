import { create } from 'zustand'
import { useLLMStore } from './llm-store'
import { useProjectStore } from './project-store'
import {
  loadConversations, loadBusyEnter, loadEnterBehavior, loadGlobalEffort,
  loadGlobalPermissionMode, saveBusyEnter, saveConversation,
  saveConversations, clearConversations, saveEnterBehavior, saveGlobalEffort,
  saveGlobalPermissionMode,
  type EnterBehavior,
} from './agent/persist'
import {
  findConversation, patchConversation, patchMessage, appendTurn,
  removeMessage, truncateFromMessage, appendPending, dismissPending as dismissPendingEntry,
} from './agent/transcript'
import { applySlashCommand } from './agent/slash-commands'
import { deriveConversationTitle } from './agent/conversation-title'
import { transition, stageIsBusy, type AgentStage } from './agent/stage-machine'
import {
  bootstrapTools, applyPendingCurrentBook, deleteEngineSession,
  abortEngineSession, applyEnginePermission, replyQuestion, dismissQuestion,
  replyPermissionRequest, removeLlmCallsForConversation, clearAllLlmCalls,
} from './agent/effects'
import {
  runRound, reconcileAbortedSession, type RoundHost,
} from './agent/round-runner'
import { runHandoff } from './agent/handoff'
import { currentRuntime, noteAbort } from './agent/round-context'
import { goalContinuationPrompt } from './agent/goal'
import { clampThinkingLevel } from '../shared/model-utils'
import { getAssistantName } from './assistant-store'
import type { PermissionMode } from '../components/panels/agent/permission-presets'

import type { Attachment } from '../components/panels/agent/attachment'
import type {
  AgentConversation, AgentMessage, DeliveryMode, GoalState, MessagePart,
  PendingSubmission, SessionStats, TodoItem, PendingQuestion, PendingPermission,
} from './agent/types'

export type {
  AgentConversation, AgentMessage, DeliveryMode, GoalState, MessagePart,
  PendingSubmission, SessionStats, TodoItem, EnterBehavior,
  PendingQuestion, PendingPermission,
}

/* 引擎回执与互动提问结构动态，按字段收窄 */

const genId = (): string => crypto.randomUUID()

/** 刚入队的助手占位消息：空文待流式回填，工具调用与产物清单先给空数组 */
function createAssistantMessage(): AgentMessage {
  const now = Date.now()
  return {
    id: genId(),
    role: 'assistant',
    content: '',
    createdAt: now,
    streaming: true,
    toolCalls: [],
    artifacts: [],
    activity: '已发送',
    stepCount: 0,
    lastActiveAt: now,
  }
}

/** 落盘一条错误回执助手消息：与占位消息同属新建助手条目，但不带流式与工具清单那套占位状态 */
function createAssistantError(content: string): AgentMessage {
  return {
    id: genId(),
    role: 'assistant',
    content,
    createdAt: Date.now(),
    isError: true,
  }
}

/** 工具确认承诺：引擎等待授权时挂起，确认/拒绝/中止时一次性落定 */
const pendingConfirmations = new Map<string, (ok: boolean) => void>()

/** 会话落盘节流：流式期间按 5s 写当前会话一条，结构变化才全量写 */
let saveTimer: ReturnType<typeof setTimeout> | null = null

export interface SubmitOptions {
  conversationId?: string
  attachments?: Attachment[]
  /** Ctrl/⌘+Enter 的互补投递：繁忙时取与「回车行为」偏好相反的排队/插话模式；空闲投递路径不受影响 */
  accelerated?: boolean
}

export type SubmitResult =
  | { ok: true; admitted?: 'pending' }
  | { ok: false; reason: string }

export interface AgentState {
  // ===== 界面事实 =====
  conversations: AgentConversation[]
  activeConversationId: string | null
  showHistory: boolean
  generating: boolean
  toolsInitialized: boolean
  globalEffort: string
  busyEnter: DeliveryMode
  globalPermissionMode: PermissionMode
  enterBehavior: EnterBehavior
  /** 「工作步骤展示」的三档已删：过程行现在只有一套行为（默认展开、点组头才收起、单步再看详情），不再有显示档位 */
  pendingQuestion: PendingQuestion | null
  pendingPermission: PendingPermission | null
  /**
   * 回执没送到引擎时的提示（提问卡/权限卡上显示）。
   *
   * 「点了没反应」和「点了但请求丢了」必须能区分：前者是 UI bug，后者是连接断了。
   * 回执失败**不清 pending**（卡片留着可以再点一次），只在这里写一句原因（审计 P1-2）。
   */
  pendingFeedback: string | null
  lastUserText: string | null
  /** 当前对话阶段；繁忙与否由它推导 */
  stage: AgentStage

  getActiveConversation(): AgentConversation | null

  // ===== 动作 =====
  bootstrapTools(): void
  openConversation(): AgentConversation
  activateConversation(convId: string): void
  removeConversation(convId: string): void
  removeMessage(convId: string, msgId: string): void
  rewindFromMessage(convId: string, msgId: string): void
  resetAllConversations(): void

  toggleHistoryPanel(): void
  setHistoryVisible(visible: boolean): void
  setThinkingEffort(effort: string): void
  setDeliveryPreference(mode: DeliveryMode): void

  armGoal(convId: string | undefined, text: string, attachments?: Attachment[], maxRounds?: number): void
  suspendGoal(convId?: string): void
  reactivateGoal(convId?: string): void
  dropGoal(convId?: string): void
  reviseGoal(convId: string | undefined, text: string): void

  setEnterBehavior(mode: EnterBehavior): void
  setDefaultPermissionMode(mode: PermissionMode): void
  applyPermissionMode(convId: string | undefined, mode: PermissionMode): void
  dismissPending(convId: string, localId: string): void
  attachModel(convId: string | undefined, modelId: string): void

  submit(content: string, opts?: SubmitOptions): Promise<SubmitResult>
  retryLast(): Promise<SubmitResult>
  abort(reason?: 'user' | 'steer'): void
  resolveConfirmation(toolId: string, ok: boolean): void
  replyQuestion(answers: string[][]): Promise<void>
  dismissQuestion(): Promise<void>
  replyPermissionRequest(response: 'once' | 'always' | 'reject'): Promise<void>
}

/** 阶段转移只走这一处：同步推导出 generating，不再另存一份繁忙标记 */
function applyStage(cur: AgentStage, next: AgentStage): Pick<AgentState, 'stage' | 'generating'> {
  const g = transition(cur, next)
  const stage = g.ok ? g.stage : next
  return { stage, generating: stageIsBusy(stage) }
}

export const useAgentStore = create<AgentState>((set, get) => {
  const getActiveConversation = (): AgentConversation | null =>
    get().conversations.find(c => c.id === get().activeConversationId) ?? null

  /**
   * 定位目标会话：显式传入的 convId 优先；空串/缺省回落到当前打开的会话。
   * 旧语义里 goal/权限/模型这几个动作本就只作用于当前会话，调用方传 '' 与不传等价。
   */
  const resolveConversation = (convId?: string): AgentConversation | undefined => {
    const id = convId?.trim() || get().activeConversationId
    return id ? findConversation(get().conversations, id) : undefined
  }

  /** 当前会话的单条落盘；全量写留给结构变化 */
  const saveActiveConversation = (): void => {
    const conv = getActiveConversation()
    if (conv) saveConversation(conv)
  }

  const schedulePersist = (): void => {
    if (saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      saveActiveConversation()
    }, 5000)
  }

  const flushPersist = (): void => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
    saveActiveConversation()
  }

  const patchAssistantError = (convId: string, msgId: string, text: string): void => {
    set(s => ({
      conversations: patchMessage(s.conversations, convId, msgId, m => ({
        ...m,
        streaming: false,
        thinking: false,
        content: text,
        isError: true,
        activity: '',
        // 出错时没跑完的步骤同样要收口，否则界面里会留下永久转圈的行
        toolCalls: (m.toolCalls || []).map(t =>
          t.status === 'running' || t.status === 'pending' ? { ...t, status: 'interrupted' as const } : t),
      })),
    }))
  }

  const handoffHost = {
    conversations: () => get().conversations,
    patchConversation: (convId: string, updater: (c: AgentConversation) => AgentConversation) =>
      set(s => ({ conversations: patchConversation(s.conversations, convId, updater) })),
    dismissPending: (convId: string, localId: string) =>
      set(s => ({ conversations: dismissPendingEntry(s.conversations, convId, localId) })),
    submit: (text: string, opts: SubmitOptions) => get().submit(text, opts),
  }

  /** 组装 runner 反向通道：编排层只通过这些回调改状态 */
  const buildRoundHost = (): RoundHost => ({
    conversation: convId => get().conversations.find(c => c.id === convId),
    patchMessage: (convId, msgId, updater) =>
      set(s => ({ conversations: patchMessage(s.conversations, convId, msgId, updater) })),
    patchConversation: (convId, updater) =>
      set(s => ({ conversations: patchConversation(s.conversations, convId, updater) })),
    setPendingQuestion: q => set({ pendingQuestion: q }),
    setPendingPermission: p => set({ pendingPermission: p }),
    globalEffort: () => get().globalEffort,
    globalPermissionMode: () => get().globalPermissionMode,
    projectRoot: () => useProjectStore.getState().currentProject?.path ?? '',
    markStreaming: () => { if (get().stage === 'preparing') set({ stage: 'streaming' }) },
    markSettling: () => {
      const g = transition(get().stage, 'settling')
      if (g.ok) set({ stage: g.stage })
    },
    persistEffort: level => { saveGlobalEffort(level); set({ globalEffort: level }) },
    schedulePersist,
    flushPersist,
    handoffAfterRound: (convId, acc) => runHandoff(handoffHost, convId, acc),
  })

  /** 繁忙时把新提交吸收进队列；插话命中在飞的同一轮才中止它 */
  const absorbPending = (text: string, accelerated: boolean, targetConvId: string | undefined, attachments?: Attachment[]): void => {
    const state = get()
    const conv = targetConvId
      ? state.conversations.find(c => c.id === targetConvId)
      : getActiveConversation()
    if (!conv) return
    const mode: DeliveryMode = accelerated
      ? (state.busyEnter === 'steer' ? 'queue' : 'steer')
      : state.busyEnter
    const entry: PendingSubmission = {
      localId: genId(), text, delivery: mode, createdAt: Date.now(), attachments,
    }
    set(s => ({ conversations: appendPending(s.conversations, conv.id, entry) }))
    const rt = currentRuntime()
    if (mode === 'steer' && rt && rt.convId === conv.id) get().abort('steer')
  }

  const releaseStage = (next: AgentStage): void => {
    set(s => applyStage(s.stage, next))
  }

  return {
    // ===== 初始事实 =====
    conversations: loadConversations(),
    activeConversationId: null,
    showHistory: false,
    generating: false,
    toolsInitialized: false,
    globalEffort: loadGlobalEffort() || 'high',
    busyEnter: loadBusyEnter(),
    globalPermissionMode: loadGlobalPermissionMode(),
    enterBehavior: loadEnterBehavior(),
    pendingQuestion: null,
    pendingPermission: null,
    pendingFeedback: null,
    lastUserText: null,
    stage: 'idle',

    getActiveConversation,

    // ===== 工具注册 =====
    bootstrapTools: () => {
      if (get().toolsInitialized) return
      bootstrapTools()
      set({ toolsInitialized: true })
    },

    // ===== 会话结构 =====
    openConversation: () => {
      get().bootstrapTools()
      const llm = useLLMStore.getState()
      const newConv: AgentConversation = {
        id: genId(),
        title: '新对话',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
        modelId: llm.defaultModelId,
      }
      set(s => ({
        conversations: [newConv, ...s.conversations],
        activeConversationId: newConv.id,
        showHistory: false,
        pendingQuestion: null,
        pendingPermission: null,
        pendingFeedback: null,
        lastUserText: null,
      }))
      saveConversations(get().conversations)
      return newConv
    },

    activateConversation: convId => {
      /* 切会话必须清掉「上一轮的待答卡 / 重发文本」（审计 P1-1 ②）。
         这些字段是全局单例，不清就会把 A 会话的提问卡带到 B 会话上，
         在 B 里作答会把答案回给 A 的引擎轮次。 */
      set({
        activeConversationId: convId,
        pendingQuestion: null,
        pendingPermission: null,
        pendingFeedback: null,
        lastUserText: null,
      })
    },

    removeConversation: convId => {
      const target = findConversation(get().conversations, convId)
      if (!target) return
      set(s => {
        const rest = s.conversations.filter(c => c.id !== convId)
        const deletingActive = s.activeConversationId === convId
        const nextActive = deletingActive ? rest[0]?.id ?? null : s.activeConversationId
        /* 删掉的会话如果正好攥着一张待答卡，卡也要跟着走——否则它会挂在
           已经没有引擎会话的界面上，点提交只会 404。
           正在看的这条会话被删时，待答卡 / 重发文本 / 提问反馈都只能属于它，
           一律清掉；否则重试会把已删会话的最后一句发到新选中的会话上。 */
        const owned = (sessionID?: string) => !!target.wuqiaoSessionId && sessionID === target.wuqiaoSessionId
        return {
          conversations: rest,
          activeConversationId: nextActive,
          ...(deletingActive
            ? {
                lastUserText: null,
                pendingQuestion: null,
                pendingFeedback: null,
                pendingPermission: null,
              }
            : {}),
          ...(owned(s.pendingQuestion?.sessionID)
            ? { pendingQuestion: null, pendingFeedback: null }
            : {}),
          ...(owned(s.pendingPermission?.sessionID)
            ? { pendingPermission: null, pendingFeedback: null }
            : {}),
        }
      })
      saveConversations(get().conversations)
      removeLlmCallsForConversation(convId)
      if (target.wuqiaoSessionId) void deleteEngineSession(target.wuqiaoSessionId).catch(() => {})
    },

    removeMessage: (convId, msgId) => {
      set(s => ({ conversations: removeMessage(s.conversations, convId, msgId) }))
      saveConversations(get().conversations)
    },

    rewindFromMessage: (convId, msgId) => {
      set(s => ({ conversations: truncateFromMessage(s.conversations, convId, msgId) }))
      saveConversations(get().conversations)
    },

    resetAllConversations: () => {
      for (const conv of get().conversations) {
        if (conv.wuqiaoSessionId) void deleteEngineSession(conv.wuqiaoSessionId).catch(() => {})
      }
      set({ conversations: [], activeConversationId: null })
      clearConversations()
      clearAllLlmCalls()
    },

    // ===== 界面偏好 =====
    toggleHistoryPanel: () => set(s => ({ showHistory: !s.showHistory })),
    setHistoryVisible: visible => set({ showHistory: visible }),

    setThinkingEffort: effort => {
      saveGlobalEffort(effort)
      set({ globalEffort: effort })
    },

    setDeliveryPreference: mode => {
      saveBusyEnter(mode)
      set({ busyEnter: mode })
    },

    // ===== 目标 =====
    armGoal: (convId, text, attachments, maxRounds) => {
      const conv = resolveConversation(convId)
      const trimmed = text.trim()
      if (!conv || !trimmed) return
      const goal: GoalState = {
        text: trimmed,
        status: 'active',
        roundsRun: 0,
        // 默认 20 轮上限：用户没指定就用这个，防止无人值守持续烧钱
        maxRounds: maxRounds && maxRounds > 0 ? maxRounds : 20,
        createdAt: Date.now(),
      }
      set(s => ({ conversations: patchConversation(s.conversations, conv.id, c => ({ ...c, goal })) }))
      /* 立刻开第一轮：目标已 armed，不用等用户再发一句话。
         附件随这一轮走；后续 goal 轮次从普通会话历史里读到它们，目标领域不存附件状态。 */
      setTimeout(() => {
        void get().submit(goalContinuationPrompt(goal, 1), {
          conversationId: conv.id,
          ...(attachments?.length ? { attachments } : {}),
        })
      }, 0)
    },

    suspendGoal: convId => {
      const conv = resolveConversation(convId)
      if (!conv?.goal) return
      get().abort()
      set(s => ({
        conversations: patchConversation(s.conversations, conv.id, c =>
          c.goal ? { ...c, goal: { ...c.goal, status: 'paused' } } : c),
      }))
    },

    reactivateGoal: convId => {
      const conv = resolveConversation(convId)
      const g = conv?.goal
      if (!g || g.status !== 'paused') return
      set(s => ({
        conversations: patchConversation(s.conversations, conv.id, c =>
          c.goal ? { ...c, goal: { ...c.goal, status: 'active', blockedReason: undefined } } : c),
      }))
      setTimeout(() => {
        void get().submit(goalContinuationPrompt(g, g.roundsRun + 1), { conversationId: conv.id })
      }, 0)
    },

    dropGoal: convId => {
      const conv = resolveConversation(convId)
      if (!conv) return
      set(s => ({
        conversations: patchConversation(s.conversations, conv.id, c => ({ ...c, goal: undefined })),
      }))
    },

    reviseGoal: (convId, text) => {
      const conv = resolveConversation(convId)
      const trimmed = text.trim()
      if (!conv || !trimmed) return
      set(s => ({
        conversations: patchConversation(s.conversations, conv.id, c =>
          c.goal ? { ...c, goal: { ...c.goal, text: trimmed } } : c),
      }))
    },

    // ===== 其他偏好与权限 =====
    setEnterBehavior: mode => {
      saveEnterBehavior(mode)
      set({ enterBehavior: mode })
    },

    setDefaultPermissionMode: mode => {
      saveGlobalPermissionMode(mode)
      set({ globalPermissionMode: mode })
    },

    applyPermissionMode: (convId, mode) => {
      const conv = resolveConversation(convId)
      if (!conv) {
        get().setDefaultPermissionMode(mode)
        return
      }
      set(s => ({
        conversations: patchConversation(s.conversations, conv.id, c => ({ ...c, permissionMode: mode })),
      }))
      if (!conv.wuqiaoSessionId) return
      void applyEnginePermission(conv.wuqiaoSessionId, mode)
        .then(perm => {
          set(s => ({
            conversations: patchConversation(s.conversations, conv.id, c =>
              ({ ...c, permissionError: perm.success ? undefined : perm.error })),
          }))
        })
        .catch(() => {})
    },

    dismissPending: (convId, localId) => {
      set(s => ({ conversations: dismissPendingEntry(s.conversations, convId, localId) }))
    },

    attachModel: (convId, modelId) => {
      const llm = useLLMStore.getState()
      const model = llm.models.find(m => m.id === modelId)
      if (!model) return
      /* 先落默认模型，再找会话。
       * 面板还没有会话时（空态）选择模型，原来会在 conv 判空处直接 return，
       * 默认模型没变、下一条会话又拿旧模型——用户看到的就是“选了没反应”。
       * 空态没有会话可打补丁，但默认必须先改，openConversation 会继承它。 */
      llm.setDefault(modelId)
      const conv = resolveConversation(convId)
      if (!conv) return
      const fixed = clampThinkingLevel(model, get().globalEffort)
      if (fixed && fixed !== get().globalEffort) {
        saveGlobalEffort(fixed)
        set({ globalEffort: fixed })
      }
      set(s => ({
        conversations: patchConversation(s.conversations, conv.id, c => ({ ...c, modelId })),
      }))
    },

    // ===== 提交与轮次 =====
    submit: async (content, opts) => {
      const state = get()
      const text = (content ?? '').trim()
      if (!text && !(opts?.attachments?.length)) return { ok: false, reason: 'empty' }

      let conv = opts?.conversationId
        ? findConversation(state.conversations, opts.conversationId)
        : getActiveConversation()
      if (!conv) conv = get().openConversation()
      const convId = conv.id

      // 建书那一轮延后登记的当前书指针，在真正发对话前落盘
      await applyPendingCurrentBook()

      if (stageIsBusy(get().stage)) {
        absorbPending(text, opts?.accelerated === true, convId, opts?.attachments)
        return { ok: true, admitted: 'pending' }
      }

      const guard = transition(get().stage, 'preparing')
      if (!guard.ok) {
        absorbPending(text, opts?.accelerated === true, convId, opts?.attachments)
        return { ok: true, admitted: 'pending' }
      }

      // 上一轮被中止：先等引擎会话空闲，等不到才清 sessionId 走重建
      await reconcileAbortedSession(buildRoundHost(), conv)

      get().bootstrapTools()

      // 斜杠命令是早退路径：handled 就不进引擎
      const slash = applySlashCommand(text, {
        activeConversation: getActiveConversation,
        createConversation: () => get().openConversation(),
        setMessages: (cid, update) =>
          set(s => ({
            conversations: patchConversation(s.conversations, cid, c => ({ ...c, messages: update(c.messages) })),
          })),
        appendMessage: (cid, message) =>
          set(s => ({
            conversations: patchConversation(s.conversations, cid, c => ({ ...c, messages: [...c.messages, message] })),
          })),
        release: () => releaseStage('idle'),
        newId: genId,
      })
      if (slash.kind === 'handled') return { ok: true }
      const payload = slash.content

      const llm = useLLMStore.getState()
      const effectiveModelId = conv.modelId ?? llm.defaultModelId

      const userMsg: AgentMessage = {
        id: genId(),
        role: 'user',
        content: payload,
        createdAt: Date.now(),
        attachments: opts?.attachments?.map(a => ({
          id: a.id, kind: a.kind, name: a.name, mime: a.mime, size: a.size, url: a.url, thumb: a.thumb,
        })),
      }
      const assistantMsg = createAssistantMessage()
      /* 标题只在第一条消息时定一次；同一批会话常共享项目简报前缀，
         交给 deriveConversationTitle 去噪/取句/避重，别再用首 24 字。
         只有附件、没有正文时退回附件名——留成"新对话"等于又制造一排同名条目。 */
      const title = conv.messages.length === 0
        ? deriveConversationTitle(payload || opts?.attachments?.[0]?.name || '', get().conversations.map(c => c.title))
        : conv.title

      set(s => ({
        ...applyStage(s.stage, 'preparing'),
        lastUserText: payload,
        conversations: appendTurn(s.conversations, convId, userMsg, assistantMsg, title),
      }))
      schedulePersist()

      if (!effectiveModelId) {
        patchAssistantError(convId, assistantMsg.id, '请先在设置中配置 AI 模型。')
        releaseStage('failed')
        flushPersist()
        return { ok: false, reason: 'no-model' }
      }

      const host = buildRoundHost()
      try {
        await runRound(host, { convId, assistantMsgId: assistantMsg.id, text: payload, attachments: opts?.attachments })
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        const isEngineDown = /serve 未启动|启动失败|ECONNREFUSED|fetch failed/i.test(msg)
        patchAssistantError(
          convId, assistantMsg.id,
          isEngineDown
            ? `引擎没连上：${msg}\n\n请确认${getAssistantName()}服务在运行，或重启应用后再试。`
            : `这一轮出错了：${msg}`,
        )
        releaseStage('failed')
        flushPersist()
        return { ok: false, reason: msg }
      }

      releaseStage('idle')
      flushPersist()
      return { ok: true }
    },

    retryLast: async () => {
      const state = get()
      const lastUser = state.lastUserText
        ?? [...(getActiveConversation()?.messages ?? [])].reverse().find(m => m.role === 'user')?.content
      if (!lastUser) {
        const errMsg = createAssistantError('没有可重发的内容。')
        set(s => ({
          conversations: patchConversation(s.conversations, s.activeConversationId ?? '', c =>
            ({ ...c, messages: [...c.messages, errMsg] })),
        }))
        return { ok: false, reason: 'empty' }
      }

      if (stageIsBusy(get().stage)) {
        const rt = currentRuntime()
        if (!rt) {
          releaseStage('idle')
        } else {
          const errMsg = createAssistantError('繁忙中：上一条还在生成，请等它结束或停止后再重发。')
          set(s => ({
            conversations: patchConversation(s.conversations, s.activeConversationId ?? '', c =>
              ({ ...c, messages: [...c.messages, errMsg] })),
          }))
          return { ok: false, reason: 'busy' }
        }
      }

      // 移除上一条失败的助手消息，避免重试时把旧错误留在记录里
      /* 只收拾当前这条会话的最后一条错误消息：遍历全部会话会顺手删掉
         别的会话里的错误行。 */
      const convId = get().activeConversationId
      if (convId) {
        set(s => ({
          conversations: patchConversation(s.conversations, convId, c => ({
            ...c,
            messages: c.messages.filter((m, i) =>
              !(m.role === 'assistant' && m.isError && i === c.messages.length - 1)),
          })),
        }))
      }
      return get().submit(lastUser)
    },

    abort: reason => {
      const rt = currentRuntime()
      if (rt) {
        rt.abort.abort()
        noteAbort(rt.convId, reason ?? 'user')
        const conv = findConversation(get().conversations, rt.convId)
        if (conv?.wuqiaoSessionId) {
          void abortEngineSession(conv.wuqiaoSessionId).catch(() => {})
        }
      }
      for (const resolve of pendingConfirmations.values()) resolve(false)
      pendingConfirmations.clear()

      set(s => ({
        conversations: s.conversations.map(c => ({
          ...c,
          messages: c.messages.map(m =>
            m.streaming
              ? { ...m, streaming: false, toolCalls: (m.toolCalls || []).map(t =>
                  t.status === 'running' || t.status === 'pending'
                    ? { ...t, status: 'interrupted' as const }
                    : t) }
              : m),
          })),
        // 中止 = 这轮的待答卡/权限卡都作废：引擎侧已经按「拒绝」收尾（agent-session.abort），
        // 界面还留着卡片就成了点不动的幽灵（审计 P2-5）。
        pendingQuestion: null,
        pendingPermission: null,
        pendingFeedback: null,
      }))
      releaseStage('idle')
    },

    resolveConfirmation: (toolId, ok) => {
      const resolve = pendingConfirmations.get(toolId)
      if (resolve) {
        pendingConfirmations.delete(toolId)
        resolve(ok)
      }
      set(s => ({
        conversations: s.conversations.map(c => ({
          ...c,
          messages: c.messages.map(m => ({
            ...m,
            toolCalls: (m.toolCalls || []).map(t =>
              t.id === toolId
                ? { ...t, status: ok ? 'completed' as const : 'failed' as const, error: ok ? undefined : '' }
                : t),
          })),
        })),
      }))
      saveConversations(get().conversations)
    },

    replyQuestion: async answers => {
      const pending = get().pendingQuestion
      if (!pending) return
      const normalized = pending.questions.map((q, qi) => {
        if (!q.options || q.options.length === 0) return answers[qi] ?? []
        const picked = answers[qi] ?? q.options[0].label
        return Array.isArray(picked) ? picked : [picked]
      })
      const delivered = await replyQuestion(pending.id, normalized)
      if (!delivered) {
        /* 送不到就**别清卡**：这张卡还能再点一次，提示告诉用户为什么没反应 */
        set({ pendingFeedback: '回执没送到引擎（连接可能已断）。卡片已保留，再点一次「提交」，或直接中止这一轮。' })
        return
      }
      set({ pendingQuestion: null, pendingFeedback: null })
    },

    dismissQuestion: async () => {
      const pending = get().pendingQuestion
      if (!pending) return
      const delivered = await dismissQuestion(pending.id)
      if (!delivered) {
        set({ pendingFeedback: '拒绝没有送到引擎（连接可能已断）。卡片已保留，可以再点一次 ✕，或直接中止这一轮。' })
        return
      }
      set({ pendingQuestion: null, pendingFeedback: null })
    },

    replyPermissionRequest: async response => {
      const pending = get().pendingPermission
      if (!pending) return
      const delivered = await replyPermissionRequest(pending.sessionID, pending.id, response)
      if (!delivered) {
        set({ pendingFeedback: '权限答复没送到引擎（连接可能已断）。卡片已保留，再选一次；引擎侧 10 分钟无回应会按拒绝收尾。' })
        return
      }
      set({ pendingPermission: null, pendingFeedback: null })
    },
  }
})

// 进程退出前把当前会话落盘一次；环境不提供监听 API 时跳过（测试环境）
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => {
    saveConversations(useAgentStore.getState().conversations)
  })
}