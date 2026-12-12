/**
 * TodoPanel — 输入框上方的任务清单
 *
 * 结构与样式约定：
 *   · 根节点：盒状卡片，水平居中、左右留边距，不随内容换行；最大宽度受卡片宽度限制，
 *     圆角、面板底色、面板阴影，无边框，超出部分裁切
 *   · 主体：纵向排列，间距 8px，上下 6px / 左右 12px 内边距
 *   · 头部一行：左对齐、可点击、透明底无边框；前导图标位、标题、进度文案、箭头依次排列，
 *     间距 10px，整行占满宽度
 *   · 标题用主文本色、13px / 500 / 24px 行高；进度文案用三级文本色、可省略、13px / 400 / 20px
 *   · 列表：纵向排列，间距 8px，最高 180px 内滚动，无项目符号
 *   · 条目：二级文本色，横向排列，间距 10px，13px / 20px；图标位 16×16 不缩，内容省略号不换行
 *
 * 状态映射：
 *     completed → done    in_progress → ongoing    pending → idle
 *
 * 中文文案为自拟；结构与数值沿用上述约定（标题 + 「N 项已完成 · N 项进行中 · N 项待处理」）。
 */
import { useEffect, useState } from 'react'
import { ListChecks, ChevronDown } from 'lucide-react'
import type { AgentConversation, TodoItem } from '../../../stores/agent-store'

/** 任务状态 → 标记色态
 *  上游只映射三个（completed/in_progress/pending），第四个 `cancelled` 走穷尽分支会抛错。
 *     但协议 schema 里确实有第四态。这里多认一个：cancelled → 'cancelled'，
 *     界面上划掉变暗——不能当成 pending，那会显示成"待处理"，而它其实是被放弃了。 */
function dotState(status: TodoItem['status']): 'idle' | 'ongoing' | 'done' | 'cancelled' {
  switch (status) {
    case 'completed': return 'done'
    case 'in_progress': return 'ongoing'
    case 'cancelled': return 'cancelled'
    case 'pending': return 'idle'
  }
}

/** 状态标记（wuqiao TUI 用的是 ✓ / • / 空格；这里做成有形的圆点/对勾，更清楚）
 *  颜色上 in_progress 用强调色——它是"现在正在干的那件"，该被一眼看到。 */
function StatusGlyph({ state }: { state: 'idle' | 'ongoing' | 'done' | 'cancelled' }) {
  if (state === 'done') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M2.5 6.2l2.2 2.2 4.8-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  if (state === 'cancelled') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
        <path d="M3.4 3.4l5.2 5.2M8.6 3.4l-5.2 5.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    )
  }
  if (state === 'ongoing') {
    return (
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <circle cx="6" cy="6" r="2.6" fill="currentColor" />
        <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.35" />
      </svg>
    )
  }
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.5" />
    </svg>
  )
}

/** 进度文案：只列非零项，用 ` · ` 拼接
 *  cancelled 不计入任何一项——它是"不做了"，算进"已完成"或"待处理"都是错的。
 *    界面上它自己是被划掉的那一行，一眼能看出发生过什么。 */
function progressLabel(todos: TodoItem[]): string {
  const done = todos.filter(t => t.status === 'completed').length
  const active = todos.filter(t => t.status === 'in_progress').length
  const pending = todos.filter(t => t.status === 'pending').length
  const parts: string[] = []
  if (done > 0) parts.push(`${done} 项已完成`)
  if (active > 0) parts.push(`${active} 项进行中`)
  if (pending > 0) parts.push(`${pending} 项待处理`)
  return parts.join(' · ')
}

/** 无障碍：状态词放在装饰标记旁边，供屏幕阅读器朗读 */
function statusText(status: TodoItem['status']): string {
  switch (status) {
    case 'completed': return '已完成'
    case 'in_progress': return '进行中'
    case 'cancelled': return '已取消'
    case 'pending': return '待处理'
  }
}

export default function TodoPanel({ conversation }: { conversation: AgentConversation | null | undefined }) {
  /* 默认展开还是收起：常见默认是"永远收起"，但这里要让用户看到它现在在干嘛
     （用户反馈：「agent 工作模式不能学习你的工作步骤模式吗」）。
     所以这里改成**有活就摊开、全干完就自己收回去**：
       · 只要有 in_progress / pending → 展开（一眼看到第几步、卡在哪）
       · 全部 done / cancelled → 收起（写完了不该继续占着输入框上面的地方）
     用户手动点过之后，useEffect 不再抢他的选择（只在 active 翻转时动一次）。 */
  const [collapsed, setCollapsed] = useState(true)
  const todos = conversation?.todos || []
  const active = todos.some(t => t.status === 'in_progress' || t.status === 'pending')
  useEffect(() => { setCollapsed(!active) }, [active])
  // todos.length === 0 时整个不渲染
  if (todos.length === 0) return null

  return (
    <section className="todo-panel-root" data-testid="todo-panel" aria-label="任务">
      <div className="todo-panel-body">
        <button
          type="button"
          className="todo-panel-header"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(v => !v)}
        >
          <span className="todo-panel-lead" aria-hidden="true"><ListChecks size={14} strokeWidth={1.6} /></span>
          <span className="todo-panel-title">任务</span>
          <span className="todo-panel-progress">{progressLabel(todos)}</span>
          <span className="todo-panel-chevron" aria-hidden="true">
            <ChevronDown
              size={12}
              strokeWidth={1.6}
              style={{ transition: 'transform .12s', transform: collapsed ? 'none' : 'rotate(180deg)' }}
            />
          </span>
        </button>

        {!collapsed && (
          <ul className="todo-panel-list">
            {todos.map((t, i) => {
              const st = dotState(t.status)
              return (
                <li
                  key={i}
                  className="todo-panel-item"
                  style={
                    st === 'done' ? { opacity: 0.6 }
                      : st === 'cancelled' ? { opacity: 0.45, textDecoration: 'line-through' }
                      : undefined
                  }
                >
                  <span
                    className="todo-panel-glyph"
                    style={{
                      color: st === 'ongoing' ? 'var(--color-accent)'
                        : st === 'done' ? 'var(--color-success, #6b9e78)'
                        : 'var(--color-text-muted)',
                    }}
                    aria-hidden="true"
                  >
                    <StatusGlyph state={st} />
                  </span>
                  <span className="todo-panel-content" title={t.content}>{t.content}</span>
                  <span className="sr-only">{statusText(t.status)}</span>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}
