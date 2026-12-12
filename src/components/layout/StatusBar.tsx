/**
 * StatusBar — 窗口底部那条状态栏（跨整个宽度）。
 *
 * 它为什么要回来：上一版把它整条删了，理由是"没有内容可放"。可写到第 80 章时，
 * 创作者真正想随时知道的是四件事——**这一章多少字 / 全书多少字 / 今天写了多少 /
 * 光标在哪**。这四个都是真实数字，而且四个都有现成的源：
 *   · 本章字数、光标  → editor-status-store（编辑器上报）
 *   · 全书 / 今日     → manuscript-store（主进程一次读盘）
 *   · AI 是否在生成   → agent-store（最后一条消息是否 streaming）
 * 所以它不是"为了填一条带子而摆数字"，是四个真实状态没有别的地方可放。
 *
 * 只在工作台显示（主页不显示）：主页有自己的概览卡，重复一整套数字没意义。
 */
import { useEditorStatusStore, type SaveState } from '../../stores/editor-status-store'
import { useManuscriptStore } from '../../stores/manuscript-store'
import { useAgentStore } from '../../stores/agent-store'
import { useAssistantName } from '../../stores/assistant-store'
import { formatCount } from '../ui/format-count'

/** 保存状态位 → 状态栏文案；idle / saved 都落"已保存" */
function savedLabel(saved: SaveState): string {
  switch (saved) {
    case 'error':
      return '保存失败'
    case 'editing':
      return '编辑中…'
    case 'saving':
      return '正在保存…'
    default:
      return '已保存'
  }
}

export default function StatusBar() {
  const assistantName = useAssistantName()
  const words = useEditorStatusStore(s => s.words)
  const line = useEditorStatusStore(s => s.line)
  const col = useEditorStatusStore(s => s.col)
  const saved = useEditorStatusStore(s => s.saved)
  const totalWords = useManuscriptStore(s => s.totalWords)
  const todayWords = useManuscriptStore(s => s.todayWords)
  const wordsIncomplete = useManuscriptStore(s => s.wordsIncomplete)
  const chapterCount = useManuscriptStore(s => s.chapters.length)

  // 是否在生成：看当前会话最后一条消息的 streaming 位（agent-store 的真源）
  const busy = useAgentStore((s) => {
    const conv = s.conversations.find(c => c.id === s.activeConversationId)
    if (!conv) return false
    return conv.messages.some(m => m.streaming)
  })

  return (
    <div className="st-status" role="status" aria-live="polite">
      <span className="st-status-item">{savedLabel(saved)}</span>
      <span className="st-status-item">本章 {formatCount(words)} 字</span>
      <span
        className="st-status-item"
        title={wordsIncomplete ? '部分章节读取失败，全书字数合计不完整' : undefined}
      >
        全书 {wordsIncomplete ? '—' : formatCount(totalWords)} 字 · {chapterCount} 章
      </span>
      {todayWords > 0 && <span className="st-status-item">今日 +{formatCount(todayWords)} 字</span>}

      <span className="st-status-spacer" />

      {line > 0 && <span className="st-status-item">第 {line} 行，第 {col} 列</span>}
      <span className="st-status-ai" title={busy ? `${assistantName}正在写` : `${assistantName}空闲`}>
        <span className={`st-status-ai-dot${busy ? ' is-busy' : ''}`} aria-hidden="true" />
        {busy ? `${assistantName}在写` : `${assistantName}待命`}
      </span>
    </div>
  )
}
