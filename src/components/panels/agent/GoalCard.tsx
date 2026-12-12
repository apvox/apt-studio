/**
 * GoalCard — 目标条带（composer 上下文堆栈的第二张卡片）
 *
 * 位置与结构约定：
 *   · 只要会话存在目标，条带就作为 composer 上下文堆叠的第二张卡片出现
 *     （位于 Todo 下方、Queue 上方）；Todo 与 Goal 使用相同的面板层级。
 *   · 运行中的目标提供暂停；已暂停/被阻塞的提供恢复；可编辑重写目标文本；可清除移除目标。
 *   · 加载中、无目标、已完成与成功清除的目标一律不渲染。
 *
 * 目标模式一次只推进一轮，条带上显示已跑轮次与上限，
 * 避免无人值守时持续堆积直到超限。
 * 随时能暂停 —— 这是"轻量推进"和"堆到炸"在界面上的区别。
 */
import { useState } from 'react'
import { Target, Pause, Play, Pencil, X, Check } from 'lucide-react'
import type { AgentConversation, GoalState } from '../../../stores/agent-store'
import { useAgentStore } from '../../../stores/agent-store'

export default function GoalCard({ conversation }: { conversation: AgentConversation | null | undefined }) {
  const suspendGoal = useAgentStore(s => s.suspendGoal)
  const reactivateGoal = useAgentStore(s => s.reactivateGoal)
  const dropGoal = useAgentStore(s => s.dropGoal)
  const reviseGoal = useAgentStore(s => s.reviseGoal)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')

  const goal: GoalState | undefined = conversation?.goal
  // 无目标 / 已完成 一律不渲染（完成了就消失，不留横幅）
  if (!goal || goal.status === 'completed') return null

  // `active` 只表示「正在跑」；`blocked` 和 `paused` 都进「可以继续」那一支
  const active = goal.status === 'active'
  const startEdit = () => { setDraft(goal.text); setEditing(true) }

  return (
    <section className="goal-card" data-testid="goal-card" aria-label="目标">
      <div className="goal-card-body">
        <div className="goal-card-header">
          <span className="goal-card-lead" aria-hidden="true"><Target size={14} strokeWidth={1.6} /></span>
          <span className="goal-card-title">目标</span>
          <span className="goal-card-progress">
            {goal.roundsRun}/{goal.maxRounds} 轮
            {/* 加 `blocked` 态：被阻塞的目标还要显示其策略代码与说明。
                ⚠️ 和 `paused` **必须分开显示**：`paused` 是"你自己按的停"，
                   `blocked` 是"策略拦的、要动一个东西才能继续"。合成一个的话，
                   用户看"已暂停"会以为按一下继续就行，实际得先把上限调大。 */}
            {goal.status === 'paused' && ' · 已暂停'}
            {goal.status === 'blocked' && ' · 已阻塞'}
          </span>

          {/* 动作按状态给：active → 暂停；其它 → 继续。任何状态都给编辑和清除。 */}
          {/* ⚠️ `blocked` 也走"继续"这一支 —— 它和 paused 一样是"可以接着跑"的状态，
              区别只在**为什么停**（显示在下面那行原因里）。 */}
          {active ? (
            <button type="button" className="goal-card-action" title="暂停（立刻停下，不会继续烧）" onClick={() => { if (conversation) suspendGoal(conversation.id) }}>
              <Pause size={13} strokeWidth={1.8} />
            </button>
          ) : (
            <button type="button" className="goal-card-action" title="恢复（接着上次的轮数继续）" onClick={() => { if (conversation) reactivateGoal(conversation.id) }}>
              <Play size={13} strokeWidth={1.8} />
            </button>
          )}
          <button type="button" className="goal-card-action" title="编辑目标" onClick={startEdit}>
            <Pencil size={12} strokeWidth={1.8} />
          </button>
          <button type="button" className="goal-card-action" title="清除目标" onClick={() => { if (conversation) dropGoal(conversation.id) }}>
            <X size={13} strokeWidth={1.8} />
          </button>
        </div>

        {editing ? (
          <div className="goal-card-edit">
            <textarea
              className="goal-card-input"
              value={draft}
              rows={2}
              autoFocus
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (conversation) reviseGoal(conversation.id, draft)
                  setEditing(false)
                }
                if (e.key === 'Escape') setEditing(false)
              }}
            />
            <button
              type="button"
              className="goal-card-action"
              title="保存（回车）"
              onClick={() => { if (conversation) reviseGoal(conversation.id, draft); setEditing(false) }}
            >
              <Check size={13} strokeWidth={2} />
            </button>
          </div>
        ) : (
          <div className="goal-card-text">{goal.text}</div>
        )}

        {/* 被阻塞时显示**策略代码与说明**。
            ⚠️ 和下面 `lastError` 分开渲染、用不同样式：
               · `blockedReason` = **策略主动挡住**（预期内、有明确代码）→ 提示色
               · `lastError`    = **上一轮自动续轮失败**（意外）→ 错误色
            合并成一个的话，"为什么停了"就分不清是设计还是 bug。
            ⚠️ 代码（`code`）也显示出来，但**放在说明后面、弱化** ——
              显示代码是为了"能对上文档/能贴给排查"，
              它不是给日常阅读的，所以不该抢在说明前面。 */}
        {goal.status === 'blocked' && goal.blockedReason && (
          <div className="goal-card-error">
            {goal.blockedReason.message}
            <span className="goal-card-code">{goal.blockedReason.code}</span>
          </div>
        )}

        {/* 失败内联显示：被拒绝的变更把错误内联呈现到条带上 */}
        {goal.lastError && <div className="goal-card-error">{goal.lastError}</div>}
      </div>
    </section>
  )
}
