import { useAgentStore } from '../../../stores/agent-store'
import { Trash2, MessageSquare } from 'lucide-react'
import { useMemo } from 'react'
import { formatRelativeTime } from '../../../utils/time'

/**
 * Agent 会话历史侧栏（V60: 左侧常驻列表形态）
 * - 显示所有会话（按更新时间倒序），点击切换
 * - 顶部"新建会话"按钮
 * - 每条可删除（hover 显示）
 */
export default function AgentHistorySidebar() {
  /* 整店订阅 → selector（4 个独立订阅）。
     这处和下面那个未 memo 的排序是叠加的：整店订阅让它每秒重渲染十几次，
     而每次重渲染都要重排一遍会话列表。拆开之后只在真正相关的变化时才重渲染。 */
  const conversations = useAgentStore(s => s.conversations)
  const activeConversationId = useAgentStore(s => s.activeConversationId)
  const activateConversation = useAgentStore(s => s.activateConversation)
  const removeConversation = useAgentStore(s => s.removeConversation)

  /* 会话列表只在会话集合变化时才重排：这层原来每次重渲染都排一遍，
     而上层的选中态、流式状态都会触发重渲染。 */
  const nonEmpty = useMemo(
    () => [...conversations].sort((a, b) => b.updatedAt - a.updatedAt).filter(c => c && c.messages.length > 0),
    [conversations],
  )

  return (
    <div
      data-wq-col="history"
      className="flex flex-col h-full"
      style={{
        backgroundColor: 'var(--color-sidebar)',
      }}
    >
      {/* V60: 无独立标题栏——顶部横线与 AgentHeader 对齐；新建会话在 Agent 顶部工具栏 */}

      {/* 会话列表 */}
      <div className="flex-1 overflow-y-auto px-1.5 py-1.5 space-y-0.5">
        {nonEmpty.length === 0 ? (
          <div className="flex items-center justify-center h-20 ui-caption" style={{ color: 'var(--color-text-muted)' }}>
            暂无对话记录
          </div>
        ) : (
          nonEmpty.map(conv => (
            <div
              key={conv.id}
              className="group flex items-center gap-1.5 px-1.5 py-1 rounded-xl cursor-pointer transition-colors"
              style={{
                backgroundColor: conv.id === activeConversationId ? 'var(--color-hover)' : 'transparent',
              }}
              onClick={() => activateConversation(conv.id)}
            >
              <MessageSquare size={11} style={{ color: 'var(--color-text-muted)', flexShrink: 0 }} />
              <div className="flex-1 min-w-0">
                <p className="ui-caption truncate" title={conv.title || '新对话'} style={{ color: conv.id === activeConversationId ? 'var(--color-text)' : 'var(--color-text-secondary)' }}>
                  {conv.title || '新对话'}
                </p>
                <p className="ui-caption" style={{ color: 'var(--color-text-muted)' }}>
                  {formatRelativeTime(conv.updatedAt)}
                </p>
              </div>
              <button
                onClick={(e) => { e.stopPropagation(); removeConversation(conv.id) }}
                className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 flex-shrink-0 p-0.5 rounded transition-all hover:text-red-400"
                style={{ color: 'var(--color-text-muted)' }}
                title="删除对话"
                aria-label={`删除对话：${conv.title || '新对话'}`}
              >
                <Trash2 size={10} />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
