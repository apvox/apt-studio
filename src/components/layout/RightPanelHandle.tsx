/**
 * RightPanelHandle — 助手收起后，右缘中间那块 30px 的"刘海"把手。
 *
 * 为什么需要它：右栏收起之后，如果没有任何可见的把手，
 * "助手在哪"就只能靠记快捷键——这在一个每天开合几十次的软件里不行。
 * 形态照原型 `.ai-tab`：absolute 贴右缘、垂直居中、只有左半边圆角，
 * 不占列宽（不是一条通栏竖带）。四角星 + 竖排「助手」。
 *
 * 数量这里不编：右栏只有对话，没有"待采纳 N 条"这种真值可拿，
 *   拿不到就不显示（显示一个假数字比不显示更糟）。
 */
import { useLayoutStore } from '../../stores/layout-store'
import { useAgentStore } from '../../stores/agent-store'
import { useAssistantName } from '../../stores/assistant-store'
import { useShortcutStore } from '../../stores/shortcut-store'
import { formatKeys } from '../../shared/shortcut-map'

export default function RightPanelHandle() {
  const assistantName = useAssistantName()
  const aiPanelOpen = useLayoutStore(s => s.workspace.right.open)
  const showRightPanel = useLayoutStore(s => s.showRightPanel)
  const agentKeys = useShortcutStore(s => s.bindings.toggleAgent)
  const aiBusy = useAgentStore((s) => {
    const conv = s.conversations.find(c => c.id === s.activeConversationId)
    return !!conv?.messages.some(m => m.streaming)
  })

  if (aiPanelOpen) return null

  return (
    <button
      className="st-ai-handle no-select"
      title={`打开${assistantName}（${formatKeys(agentKeys)}）`}
      aria-label={`打开${assistantName}`}
      onClick={() => showRightPanel('agent')}
    >
      {/* 四角星：和原型 `.ai-tab` 里那条 path 一样，单笔描边，不用 lucide 的羽毛/多星堆 */}
      <svg
        className={aiBusy ? 'is-busy' : undefined}
        width="13"
        height="13"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3l1.8 4.7L18.5 9.5 13.8 11.3 12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" />
      </svg>
      <span className="st-ai-handle-text">{assistantName}</span>
      {aiBusy && <span className="st-ai-handle-dot" aria-hidden="true" />}
    </button>
  )
}
