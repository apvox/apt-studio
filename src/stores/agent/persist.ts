import { isPermissionMode, type PermissionMode } from '../../components/panels/agent/permission-presets'
import type { AgentConversation, AgentMessage, DeliveryMode, GoalState, SessionStats } from './types'
import { normalizeConversationTitles } from './conversation-title'
import { getAssistantName } from '../assistant-store'

/**
 * 会话与偏好的本地持久化。
 *
 * 全部落 localStorage，读回时要**清洗**而不是"有就信"：
 * 旧版本写过错数（缓存命中 > 总输入），也写过缺字段的结构，
 * 不洗的话界面会一直显示一个假值 —— 累计量不会自我纠错。
 *
 * 读一律返回可用值：读不到、坏了、类型不对，都给默认值，绝不抛。
 */

export type EnterBehavior = 'send' | 'newline'

const KEY = {
  /** 会话顺序表（只存 id）。单个会话各占一个 key，见 conversationPrefix */
  conversationIndex: 'wuqiao-agent-conversations-index',
  conversationPrefix: 'wuqiao-agent-conv:',
  globalEffort: 'wuqiao-thinking-effort-global',
  busyEnter: 'wuqiao-busy-enter-delivery',
  permission: 'wuqiao-permission-mode',
  enterBehavior: 'wuqiao-enter-behavior',
} as const

function read(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function write(key: string, value: string): void {
  try { localStorage.setItem(key, value) } catch { /* 存不进去不影响当前会话 */ }
}

export function loadGlobalEffort(): string | null {
  return read(KEY.globalEffort)
}

export function saveGlobalEffort(effort: string): void {
  write(KEY.globalEffort, effort)
}

/** 繁忙时回车的行为：默认排队（可预期），插话留给 Ctrl+Enter 显式触发 */
export function loadBusyEnter(): DeliveryMode {
  return read(KEY.busyEnter) === 'steer' ? 'steer' : 'queue'
}

export function saveBusyEnter(mode: DeliveryMode): void {
  write(KEY.busyEnter, mode)
}

/** 只影响之后新建的会话，绝不改当前会话；默认中间档而不是完全权限 */
export function loadGlobalPermissionMode(): PermissionMode {
  const v = read(KEY.permission)
  return isPermissionMode(v) ? v : 'workspace-write'
}

export function saveGlobalPermissionMode(mode: PermissionMode): void {
  write(KEY.permission, mode)
}

/** 全局偏好：描述"我想怎么看"，不该跟着书走。
 *
 * 「工作步骤展示」的三档已经删掉（那不是三种交互，只是同一份文字写多写少）。
 * 旧 key `wuqiao-transcript-view` 不再读写，也不迁移：留在 localStorage 里
 * 只是一段死数据，读到就忽略——不为一个已删除的设置写迁移代码。 */
export function loadEnterBehavior(): EnterBehavior {
  return read(KEY.enterBehavior) === 'newline' ? 'newline' : 'send'
}

export function saveEnterBehavior(v: EnterBehavior): void {
  write(KEY.enterBehavior, v)
}

/**
 * 落盘前的瘦身。
 *
 * 为什么必须瘦：这一份会被**流式输出期间反复重写**（见 agent-store 的节流保存），
 * 而 `attachments[].url` 是一条完整的 `data:image/png;base64,...`——
 * 一张 3MB 的截图就是 4MB 字符串，每两秒重写一次，几分钟就是几个 G 的写入量，
 * 而且 localStorage 的配额（约 5–10MB）会直接把它顶爆，**整份会话都存不进去**。
 *
 * 所以：大图落盘时换成附件自带的缩略图（`thumb`，几十 KB）。
 *   - 小图（< 200KB）原样留，不值得为它降画质；
 *   - 没有缩略图（非图片文件）且体积大 → 留空，读回来显示文件卡片（本来也不显示内容）。
 * 代价：重启后点开大图看到的是缩略图，不是原图 —— 原图还在磁盘上，重新拖进来即可。
 */
const ATTACHMENT_INLINE_LIMIT = 200 * 1024

function slimAttachments<T extends { url: string; thumb?: string }>(attachments: T[]): T[] {
  return attachments.map(a => (a.url.length <= ATTACHMENT_INLINE_LIMIT ? a : { ...a, url: a.thumb ?? '' }))
}

function slimConversation(conversation: AgentConversation): AgentConversation {
  let changed = false
  const messages = conversation.messages.map(m => {
    if (!m.attachments?.length) return m
    const attachments = slimAttachments(m.attachments)
    if (attachments.every((a, i) => a === m.attachments![i])) return m
    changed = true
    return { ...m, attachments }
  })
  /* 排队中的消息也可能带大图：它和 messages 一样会被整条会话反复写 localStorage，
   * 不瘦身的话一张截图就能把配额顶爆，整份会话都存不进去。 */
  const pending = conversation.pending?.map(p => {
    if (!p.attachments?.length) return p
    const attachments = slimAttachments(p.attachments)
    if (attachments.every((a, i) => a === p.attachments![i])) return p
    changed = true
    return { ...p, attachments }
  })
  if (!changed) return conversation
  return { ...conversation, messages, ...(pending ? { pending } : {}) }
}

const conversationKey = (id: string) => KEY.conversationPrefix + id

/** 读盘时需要收口的工具状态：这三个都表示"那一刻还在跑" */
const IN_FLIGHT_TOOL_STATUS = new Set(['running', 'pending', 'waiting_confirm'])

/**
 * 读回会话时，把所有「当时正在跑」的运行态收口成「已中断」。
 *
 * 为什么必须有这一步：流式期间会话每 5s 落盘一次，关窗时最后一份一定带着
 * `streaming: true` / `thinking: true` / 某几行工具 `running`。但续轮的循环是
 * **进程本地**的——重启后没有任何东西会接着跑。原样读回，界面就会永远停在
 * 「思考中」加转圈，看起来像卡死实机复现）。
 *
 * 只降级、不删内容：已有的正文、思考、步骤都留着，未跑完的行标 `interrupted`；
 * 整条回复空无一物时补一条可重试的错误说明，让作者有下一步可点。
 * 没有在飞状态的消息**原样返回**（对象引用不变，读盘不会触发整树重渲染）。
 */
export function settleMessagesOnLoad(messages: AgentMessage[]): AgentMessage[] {
  let changed = false
  const next = messages.map(m => {
    const hasInFlightTool = (m.toolCalls || []).some(t => IN_FLIGHT_TOOL_STATUS.has(t.status))
    const compactionRunning = m.compaction?.status === 'running'
    if (!m.streaming && !m.thinking && !hasInFlightTool && !compactionRunning) return m

    changed = true
    const hadNothing = !(m.content || '').trim()
      && !(m.parts && m.parts.length > 0)
      && !(m.toolCalls && m.toolCalls.length > 0)

    return {
      ...m,
      streaming: false,
      thinking: false,
      activity: '',
      interrupted: m.streaming ? true : m.interrupted,
      compaction: compactionRunning
        ? { ...m.compaction!, status: 'interrupted' as const }
        : m.compaction,
      toolCalls: hasInFlightTool
        ? m.toolCalls!.map(t =>
            IN_FLIGHT_TOOL_STATUS.has(t.status) ? { ...t, status: 'interrupted' as const } : t)
        : m.toolCalls,
      // 空回复：给一句能看懂的解释 + 重试按钮（isError 只负责"显示重试"这一件事）
      ...(hadNothing
        ? {
            isError: true,
            content: `上一轮在应用重启前被中断了，没有产出。可以点下面的重试，把这一句重新交给${getAssistantName()}。`,
          }
        : {}),
    }
  })
  return changed ? next : messages
}

/** 单个会话落盘（流式期间只需要写这一条，不再整包重写全部会话）。写成功返回 true。 */
export function saveConversation(conversation: AgentConversation): boolean {
  try {
    localStorage.setItem(conversationKey(conversation.id), JSON.stringify(slimConversation(conversation)))
    return true
  } catch (e) {
    console.warn('[Agent] 会话保存失败:', conversation.id, e)
    return false
  }
}

/**
 * 全量落盘：写顺序表 + 每个会话。
 * 只在**结构变化**（新建/删除/改名/截断/清空）时用；流式更新走 saveConversation。
 * 先写会话再写表：中途崩了，表里还是旧的 id 列表，读回时最多少一条新的，
 * 不会出现"表里有一条但内容没写"的半截状态。
 *
 * 返回值是"这次是否全部写成功"。调用方（迁移）必须看它 ——
 * 配额满时一条都没写进去却把旧 key 删掉，等于把用户全部历史清空。
 */
export function saveConversations(conversations: AgentConversation[]): boolean {
  let ok = true
  for (const c of conversations) {
    if (!saveConversation(c)) ok = false
  }
  try {
    localStorage.setItem(KEY.conversationIndex, JSON.stringify(conversations.map(c => c.id)))
  } catch (e) {
    console.warn('[Agent] 会话索引保存失败:', e)
    ok = false
  }
  return ok
}

/** 读一条会话并清洗；坏了就当这条不存在（不连坐整个历史） */
function loadOne(id: string): AgentConversation | null {
  const raw = read(conversationKey(id))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || !Array.isArray(parsed.messages)) return null
    return {
      ...(parsed as AgentConversation),
      messages: settleMessagesOnLoad((parsed as AgentConversation).messages),
      stats: sanitizeStats((parsed as AgentConversation).stats),
      goal: disarmGoalOnLoad((parsed as AgentConversation).goal),
    }
  } catch {
    return null
  }
}

/**
 * 读回时纠正标题：老数据里一堆会话都叫「无巧 1.0 — Windows 桌面写作工具…」，
 * 历史侧栏挑不出来。只改 title 字段，改完顺手写回；写失败不影响这次使用，
 * 下次读回再纠正一遍（幂等）。
 */
function withNormalizedTitles(list: AgentConversation[]): AgentConversation[] {
  const { conversations, changedIds } = normalizeConversationTitles(list)
  if (!changedIds.length) return list
  for (const id of changedIds) {
    const conv = conversations.find(c => c.id === id)
    if (conv) saveConversation(conv)
  }
  return conversations
}

/** 清掉索引里已经没有的会话 key（删会话、迁移失败都会留下这种孤儿） */
function dropOrphanConversations(keep: Set<string>): void {
  try {
    const stale: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (!key || !key.startsWith(KEY.conversationPrefix)) continue
      if (!keep.has(key.slice(KEY.conversationPrefix.length))) stale.push(key)
    }
    for (const key of stale) localStorage.removeItem(key)
  } catch { /* 清理失败不影响读回 */ }
}

export function loadConversations(): AgentConversation[] {
  const indexRaw = read(KEY.conversationIndex)
  if (indexRaw) {
    try {
      const ids = JSON.parse(indexRaw)
      if (Array.isArray(ids)) {
        const list = ids
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
          .map(loadOne)
          .filter((c): c is AgentConversation => !!c)
        dropOrphanConversations(new Set(list.map(c => c.id)))
        return withNormalizedTitles(list)
      }
    } catch { /* 索引坏了就当作没有会话 */ }
  }

  return []
}

/**
 * 读回时把「进行中」降级成「已暂停」。
 *
 * 续轮循环是**进程本地**的：只有 setGoal / resumeGoal 会起下一轮，启动时没有任何东西会续。
 * 而 status 是原样存、原样读回的 —— 不降级，GoalCard 就会显示"进行中"而实际什么都没跑，
 * 用户等半天没动静。降级只改显示语义，轮数不重置，resume 一下接着跑。
 *
 * 只在读回时降级；运行时 setGoal 设的 active 是真的在跑。completed 不动。
 */
export function disarmGoalOnLoad(goal: GoalState | undefined): GoalState | undefined {
  if (!goal || goal.status !== 'active') return goal
  return { ...goal, status: 'paused' }
}

/**
 * 清洗累计统计。
 *
 * 两件事分开处理：
 *   · **字段缺失**只是"没测到" —— 补 0，不能因此整段丢掉
 *     （上一版"缺一个就丢"把用户所有历史会话的统计清空了）
 *   · **数值非法**才是"这笔账错了" —— 核心三项不合法、或缓存命中数 > 总输入，整段丢
 * 丢掉的代价只是该会话从零重新累计，不影响真实数据。
 */
export function sanitizeStats(s: SessionStats | undefined): SessionStats | undefined {
  if (!s || typeof s !== 'object') return undefined
  const raw = s as unknown as Record<string, unknown>

  for (const k of ['rounds', 'inputTokens', 'cachedTokens'] as const) {
    const v = raw[k]
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return undefined
  }
  const totalIn = raw.inputTokens as number
  if ((raw.cachedTokens as number) > totalIn) return undefined
  if (typeof raw.lastInputTokens === 'number' && raw.lastInputTokens > totalIn) return undefined

  const at = (k: string): number => {
    const v = raw[k]
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0
  }
  return {
    rounds: at('rounds'),
    decodeTokens: at('decodeTokens'),
    decodeMs: at('decodeMs'),
    ttftMs: at('ttftMs'),
    ttftRounds: at('ttftRounds'),
    steps: at('steps'),
    totalMs: at('totalMs'),
    toolMs: at('toolMs'),
    inputTokens: at('inputTokens'),
    cachedTokens: at('cachedTokens'),
    lastInputTokens: at('lastInputTokens'),
  }
}

/** 清空全部会话时把所有相关的 key 一起删，避免下次启动又把旧数组读回来 */
export function clearConversations(): void {
  try {
    const stale: string[] = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key && (key.startsWith(KEY.conversationPrefix) || key === KEY.conversationIndex)) {
        stale.push(key)
      }
    }
    for (const key of stale) localStorage.removeItem(key)
  } catch { /* 忽略 */ }
}
