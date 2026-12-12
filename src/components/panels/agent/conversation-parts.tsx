/**
 * 对话视图里两块独立的浮层/条目：待定插话气泡、回到底部按钮。
 *
 * 从 AgentConversation 抽出：它们各自只依赖少量 props，
 * 留在主组件里会把滚动状态和导轨逻辑挤在一起。
 */
import { Zap } from 'lucide-react'
import type { PendingSubmission } from '../../../stores/agent-store'

/** 回到底部按钮的定位常量（px） */
const BACK_BUTTON_RIGHT = 16
const BACK_BUTTON_BOTTOM = 100

/**
 * 待定插话气泡。
 *
 * 插话是"插进当前正在跑的这一轮"，引擎已受理但还没落进权威记录，
 * 所以半透明、虚线边、标「插话待定」。排队条目不在这里——它们在输入框上方的队列条里。
 */
export function SteerPendingBubbles({ pending }: { pending: PendingSubmission[] | undefined }) {
  const steer = (pending || []).filter(p => p.delivery === 'steer')
  if (steer.length === 0) return null

  return (
    <>
      {steer.map(p => (
        <div key={p.localId} className="flex justify-end mb-2">
          <div
            className="max-w-[88%] px-3 py-2 rounded-2xl ui-body leading-relaxed break-words whitespace-pre-wrap"
            style={{
              backgroundColor: 'rgba(var(--color-accent-rgb), 0.06)',
              border: '1px dashed rgba(var(--color-accent-rgb), 0.45)',
              color: 'var(--color-text-secondary)',
              opacity: p.error ? 1 : 0.75,
            }}
            title={p.error ? `投递失败：${p.error}` : '已插入当前这一轮，正在等它吸收'}
          >
            <div className="flex items-center gap-1 mb-1 ui-caption" style={{ color: 'var(--color-accent)' }}>
              <Zap size={9} />
              <span>{p.error ? '插话失败' : '插话待定'}</span>
            </div>
            {p.text}
            {p.error && (
              <div className="mt-1 ui-caption" style={{ color: 'var(--color-error, #ef4444)' }}>
                {p.error}
              </div>
            )}
          </div>
        </div>
      ))}
    </>
  )
}

/** 离开底部后出现的"回到底部"圆形按钮；显隐由父组件判断 */
export function BackToBottomButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="absolute z-10 flex items-center justify-center w-7 h-7 rounded-full shadow-md transition-all"
      style={{
        right: BACK_BUTTON_RIGHT,
        bottom: BACK_BUTTON_BOTTOM,
        backgroundColor: 'var(--color-sidebar)',
        border: '1px solid var(--color-border)',
        color: 'var(--color-text-secondary)',
      }}
      title="回到底部"
      onMouseEnter={e => {
        e.currentTarget.style.borderColor = 'var(--color-accent)'
        e.currentTarget.style.color = 'var(--color-accent)'
      }}
      onMouseLeave={e => {
        e.currentTarget.style.borderColor = 'var(--color-border)'
        e.currentTarget.style.color = 'var(--color-text-secondary)'
      }}
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 5v14M19 12l-7 7-7-7" />
      </svg>
    </button>
  )
}
