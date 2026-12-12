/**
 * QueueDock — 输入框上方的待处理队列条
 *
 * 约定：
 *   · 只有**排队中**的提交留在这里（插话的不进队列，它在 transcript 里显示成待定气泡）
 *   · 默认**折叠**成一行「N 条排队中」
 *   · 展开后每行三个操作：插话（Steer）/ 删除 / 重试（只在投递失败时出现）
 *   · 折叠头保留发送状态（投递失败时标红，不然折叠起来就看不见了）
 *
 * 为什么单独做一条而不是直接塞进对话流：
 *   排队的东西还没进对话。混进 transcript 会让用户以为它已经开始跑了，
 *   而实际上它要等这一轮结束——这个区别必须看得见。
 */
import { useState } from 'react'
import { ChevronRight, ListOrdered, X, Zap, AlertTriangle, Loader2 } from 'lucide-react'
import type { AgentConversation, PendingSubmission } from '../../../stores/agent-store'
import { useAgentStore } from '../../../stores/agent-store'

export default function QueueDock({ conversation }: { conversation: AgentConversation | null | undefined }) {
  const [expanded, setExpanded] = useState(false)
  const dismissPending = useAgentStore(s => s.dismissPending)

  const queued = (conversation?.pending || []).filter(p => p.delivery === 'queue')
  if (!conversation || queued.length === 0) return null

  const hasError = queued.some(p => p.error)

  return (
    <div className="mb-1 rounded-xl overflow-hidden" style={{ border: '1px solid var(--color-border)' }}>
      {/* 折叠头 */}
      <button
        onClick={() => setExpanded(v => !v)}
        className="w-full flex items-center gap-1.5 px-2 py-1 ui-caption transition-colors"
        style={{
          backgroundColor: 'var(--color-sidebar)',
          color: hasError ? 'var(--color-error, #ef4444)' : 'var(--color-text-muted)',
        }}
        onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-hover)')}
        onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'var(--color-sidebar)')}
        title={expanded ? '收起队列' : '展开队列'}
      >
        <ChevronRight
          size={11}
          style={{ transform: expanded ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }}
        />
        <ListOrdered size={11} style={{ flexShrink: 0 }} />
        <span>{queued.length} 条排队中</span>
        <span style={{ opacity: 0.6, marginLeft: 2 }}>· 等这一轮跑完自动接着发</span>
        {hasError && <AlertTriangle size={11} style={{ marginLeft: 'auto', flexShrink: 0 }} />}
      </button>

      {/* 展开：每条一行 */}
      {expanded && (
        <div style={{ backgroundColor: 'var(--color-panel)' }}>
          {queued.map(p => (
            <QueueRow
              key={p.localId}
              item={p}
              onRemove={() => dismissPending(conversation.id, p.localId)}
              onSteer={async () => {
                // 把这条排队的立刻插进正在跑的这一轮（插话 Steer）
                dismissPending(conversation.id, p.localId)
                await useAgentStore.getState().submit(p.text, {
                  conversationId: conversation.id,
                  attachments: p.attachments,
                })
              }}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function QueueRow({
  item, onRemove, onSteer,
}: {
  item: PendingSubmission
  onRemove: () => void
  onSteer: () => void | Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const failed = !!item.error

  return (
    <div
      className="flex items-start gap-2 px-2 py-1.5 ui-caption"
      style={{ borderTop: '1px solid var(--color-border)' }}
    >
      <span
        className="flex-1 min-w-0 break-words"
        style={{ color: failed ? 'var(--color-error, #ef4444)' : 'var(--color-text-secondary)' }}
        title={item.error ? `${item.text}\n\n投递失败：${item.error}` : item.text}
      >
        {item.text}
        {item.error && (
          <span style={{ display: 'block', opacity: 0.8, marginTop: 2 }}>
            投递失败：{item.error}
          </span>
        )}
      </span>

      <div className="flex items-center gap-0.5 flex-shrink-0">
        {/* 插话：把这条提到当前轮里跑 */}
        <button
          onClick={async () => { setBusy(true); try { await onSteer() } finally { setBusy(false) } }}
          disabled={busy}
          title="插话发送：不等这一轮结束，立刻插进当前正在跑的这轮"
          className="p-1 rounded transition-colors"
          style={{ color: 'var(--color-text-muted)' }}
          onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-hover)')}
          onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          {busy ? <Loader2 size={11} className="tool-spinner" /> : <Zap size={11} />}
        </button>
        <button
          onClick={onRemove}
          title="从队列里删掉"
          className="p-1 rounded transition-colors"
          style={{ color: 'var(--color-text-muted)' }}
          onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-hover)')}
          onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <X size={11} />
        </button>
      </div>
    </div>
  )
}
