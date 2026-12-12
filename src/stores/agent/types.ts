import type { InjectionBlock } from '../../components/panels/agent/ContextInjectionRow'
import type { Attachment } from '../../components/panels/agent/attachment'
import type { PermissionMode } from '../../components/panels/agent/permission-presets'
import type { ToolArtifact, ToolCallInfo } from '../../services/agent/tool-registry'

/**
 * 会话领域的纯数据类型。
 *
 * 这里只放"长什么样"，不放行为：store 与 UI 都从这里取类型，
 * 避免组件为了一个字段去 import 整个 3000 行的 store（那会把 store 的副作用一起拖进依赖图）。
 *
 * 几条不写在字段上就会踩的约定：
 *   · `parts` 是**有序**的渲染真相，`content`/`thinkingContent` 只是它的派生缓存；
 *   · `isError` 是结构化协议位，**不要**再用正文首字符判断错误；
 *   · 会话级 `stats` 是累计值，回答不了"这一轮花了多少"，逐轮数据挂在消息的 `turnUsage` 上。
 */

export interface AgentMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  createdAt: number
  /** 正在流式生成 */
  streaming?: boolean
  /**
   * 这一轮在应用退出/重启时没有收尾。
   *
   * 为什么单独一个字段而不是复用 `isError`：中断不是错误，不需要红字，
   * 但必须让作者看见"上一轮停在这儿了"，否则界面会像卡住一样停在半截。
   * 读盘时由 persist.ts 统一补上；运行中永远不会写。
   */
  interrupted?: boolean
  /** 这是一条错误提示，不是模型回复 —— UI 据此显示重试，重发逻辑据此清理 */
  isError?: boolean
  /** 正在思考（reasoning / step-start 事件） */
  thinking?: boolean
  /** 上下文压缩记录：主动 summarize 或引擎自己压缩，都算对话流里的一件事 */
  compaction?: {
    status: 'running' | 'completed' | 'unavailable' | 'interrupted'
    summary?: string
    beforeTokens?: number
    afterTokens?: number
  }
  /** 本轮注入了什么（工作区、章节引用）—— 让"它到底知不知道我在哪本书里"可核对 */
  contextBlocks?: InjectionBlock[]
  /** 本轮 token 用量；decodeMs 不含首字等待 */
  turnUsage?: {
    input: number
    cached: number
    output: number
    decodeMs: number
    ttftMs: number
  }
  /** 思考内容（不进正文，UI 折叠展示） */
  thinkingContent?: string
  /** 活体进度：正在干什么（思考中 / 正在调哪个工具） */
  activity?: string
  /** 本轮已开始的 step 数 */
  stepCount?: number
  /** 最后一次收到引擎事件的时间 —— UI 用它显示"X 秒前有动静" */
  lastActiveAt?: number
  toolCalls?: ToolCallInfo[]
  /** 有序片段：正文 / 思考 / 工具调用按发生顺序交错，避免"正文被一坨工具顶到很远" */
  parts?: MessagePart[]
  artifacts?: ToolArtifact[]
  /** 附件的最小展示字段集 —— 不含本地 path（那是草稿期的账，存进历史会过期） */
  attachments?: Array<{
    id: string; kind: 'image' | 'file'; name: string; mime: string; size: number
    /** 展示用的地址。落盘时大图会被换成 thumb，读回来仍能显示（小图） */
    url: string
    /** 缩略图（data URL，几十 KB）。原图落盘太重，用它兜住"历史里还看得见图" */
    thumb?: string
  }>
}

/** 用短字段名：一条消息可能有几十个片段，会被频繁重建 */
export type MessagePart =
  | { k: 'text'; text: string }
  | { k: 'think'; text: string }
  | { k: 'tool'; id: string }

/** 繁忙时的一条提交怎么处理：排队等这轮结束，或插进当前轮 */
export type DeliveryMode = 'queue' | 'steer'

/** 已交给引擎、还没落进 transcript 的提交 */
export interface PendingSubmission {
  localId: string
  /** 引擎受理回执里的消息 id */
  admittedId?: string
  /** 受理序号：同一队列里按它排就是引擎的处理顺序 */
  admittedSeq?: number
  text: string
  /** 随这条消息带的附件——排队/插话时不能把用户发过的图丢掉 */
  attachments?: Attachment[]
  delivery: DeliveryMode
  createdAt: number
  /** 投递失败原因（显示在队列条上，可点重试） */
  error?: string
}

/**
 * 任务清单条目，状态是引擎 `todowrite` 的原值。
 * 第四个状态 `cancelled` 不能降级成 pending —— 那是"被放弃"，显示成"待处理"就是骗人。
 */
export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled'
  priority?: string
}

/**
 * 持久目标。`roundsRun` / `maxRounds` 属于目标而不是会话：换目标就该重新计数。
 *
 * `blocked` 与 `paused` 必须分开：前者是策略拦的（撞轮数上限），后者是用户按的暂停，
 * 界面上前者要告诉你是谁拦的、为什么。`status` 用 `'completed'`（不是 `'complete'`）
 * 是为了兼容存量 localStorage，这个差别只在内部可见。
 */
export interface GoalState {
  text: string
  status: 'active' | 'paused' | 'blocked' | 'completed'
  /** 被策略挡住的代码与说明（机器可读 code + 给人看的一句话） */
  blockedReason?: { code: string; message: string }
  roundsRun: number
  /** 硬上限：到了就暂停并告知，不静默停、也不继续烧 */
  maxRounds: number
  createdAt: number
  /** 上一次自动续轮失败的原因（意外失败，与 blockedReason 区分） */
  lastError?: string
}

/** 待回答问题的选项；引擎只给 label/description，没有推荐标记 */
export interface QuestionOption {
  label: string
  description?: string
}

/** 待回答问题的单条结构：标题、题干、选项、是否多选 */
export interface PendingQuestionItem {
  header?: string
  question: string
  options?: QuestionOption[]
  multiple?: boolean
}

/** 待回答的提问请求（question.asked / question.v2.asked），回复走 POST /question/{id}/reply */
export interface PendingQuestion {
  id: string
  sessionID: string
  questions: PendingQuestionItem[]
}

/** 待响应的权限请求（permission.asked / permission.v2.asked），回复走 POST /session/{sid}/permissions/{pid} */
export interface PendingPermission {
  id: string
  sessionID: string
  permission: string
  patterns?: string[]
  always?: string[]
  metadata?: Record<string, unknown>
}

/** 会话累计统计（底部统计条）；累计值，别看它推单轮开销 */
export interface SessionStats {
  rounds: number
  decodeTokens: number
  decodeMs: number
  ttftMs: number
  ttftRounds: number
  steps: number
  /** 轮次总墙钟（含工具时间） */
  totalMs?: number
  /** 工具调用累计耗时；并行时可能大于墙钟，算模型用时要夹到 0 以上 */
  toolMs?: number
  inputTokens: number
  cachedTokens: number
  /** 最近一次请求的输入量 = 当前上下文占用（累计值算不出这个） */
  lastInputTokens: number
}

export interface AgentConversation {
  id: string
  /** 由第一条用户消息去噪取句得到；同名前缀会补序号（见 conversation-title.ts） */
  title: string
  /** 引擎侧会话 id；缺失即"下次要重建"，重建会丢上下文 */
  wuqiaoSessionId?: string
  messages: AgentMessage[]
  createdAt: number
  updatedAt: number
  /** 历史字段：模式系统已删，仅兼容存量会话数据，不再读写 */
  mode?: string
  /** 历史字段：思考档已全局化，setter 已删，仅兼容存量 */
  reasoningEffort?: string
  modelId: string | null
  /** 会话级权限档：不同书可以不同松紧；新建会话取全局默认 */
  permissionMode?: PermissionMode
  /** 权限下发失败的提示 —— 界面写着"完全权限"而引擎还在问，是最坏的一种骗人 */
  permissionError?: string
  goal?: GoalState
  /** 任务清单：存最后一次全量（todowrite 每次都是全量覆盖，存历史只会显示过期的勾） */
  todos?: TodoItem[]
  /** 在飞的提交；长度就是"还有几条没落地" */
  pending?: PendingSubmission[]
  stats?: SessionStats
}
