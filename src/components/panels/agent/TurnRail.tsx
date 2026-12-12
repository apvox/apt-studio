/**
 * TurnRail — 对话区右边缘的轮次导航条
 *
 * 结构约定：
 *   · 每一条轮次 = 一根 **20×2px 的圆角小横线**
 *   · 状态靠**长度 + 颜色**表达，不是靠图标：
 *       默认   scaleX(.6) → 12px，border 色
 *       未加载 scaleX(.4) → 8px，半透明（历史里还没加载的那部分）
 *       悬停   scaleX(.9) → 18px，tertiary 色（预览）
 *       当前   scaleX(1)  → 20px，最亮的正文色
 *       运行中 呼吸闪烁（1s ease-in-out，opacity 1 → .35）
 *   · 容器 28px 宽、右边缘 12px、垂直居中于「对话区高度 − 输入框高度」
 *   · 上下各 24px 渐隐
 *
 * 数据来源：会话里的 **user 消息**（一条用户消息 = 一轮）。
 * 轮次概念就是"一问一答"，所以按 user 消息数切片是对应的。
 */
import { useEffect, useRef, useState } from 'react'
import type { AgentConversation } from '../../../stores/agent-store'

interface Turn {
  /** 在会话里的第几轮（1 起） */
  index: number
  /** 对应的消息 id，用于滚动定位 */
  messageId: string
}

export default function TurnRail({
  conversation,
  /** 当前视口里最靠上的那一轮（由父组件算出来传进来） */
  activeTurn,
  /** 正在生成的那一轮 */
  busyTurn,
  onNavigate,
}: {
  conversation: AgentConversation | null | undefined
  activeTurn?: number
  busyTurn?: number
  onNavigate?: (messageId: string) => void
}) {
  const [preview, setPreview] = useState<number | null>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const markRefs = useRef<Map<number, HTMLButtonElement>>(new Map())

  // 把当前那一横滚进可视区（轮次多了之后它可能在滚动带外面）
  useEffect(() => {
    if (activeTurn == null) return
    const el = markRefs.current.get(activeTurn)
    if (el && scrollerRef.current) {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [activeTurn])

  // 一条用户消息 = 一轮
  const turns: Turn[] = (conversation?.messages || [])
    .filter(m => m.role === 'user')
    .map((m, i) => ({ index: i + 1, messageId: m.id }))

  if (turns.length === 0) return null

  // 每横占 10px，最后一条要留出自身高度
  const trackHeight = turns.length * 12

  return (
    <div className="turn-rail" aria-hidden={false}>
      <div className="turn-rail-frame">
        <div
          ref={scrollerRef}
          className="turn-rail-scroller"
          style={{ maxHeight: 'inherit' }}
        >
          <div className="turn-rail-marks" style={{ height: trackHeight }}>
            {turns.map(t => {
              const cls = ['turn-mark']
              if (t.index === activeTurn) cls.push('active')
              if (t.index === busyTurn) cls.push('busy')
              if (t.index === preview) cls.push('preview')
              return (
                <button
                  key={t.messageId}
                  ref={el => {
                    if (el) markRefs.current.set(t.index, el)
                    else markRefs.current.delete(t.index)
                  }}
                  type="button"
                  className={cls.join(' ')}
                  style={{ top: (t.index - 1) * 12 }}
                  title={`第 ${t.index} 轮`}
                  aria-label={`跳到第 ${t.index} 轮`}
                  aria-current={t.index === activeTurn ? 'true' : undefined}
                  onMouseEnter={() => setPreview(t.index)}
                  onMouseLeave={() => setPreview(null)}
                  onFocus={() => setPreview(t.index)}
                  onBlur={() => setPreview(null)}
                  onClick={() => onNavigate?.(t.messageId)}
                />
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
