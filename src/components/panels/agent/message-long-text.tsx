/**
 * 用户长消息折叠：只作用于用户自己的长粘贴 / 长指令。
 *
 *   · AI 回复不自动折叠，完整显示（AgentMessage 走 MarkdownContent）；
 *   · 用户气泡超过阈值收成 8 行 + 「展开」，可展开 / 收起；
 *     复制、编辑重发不受影响。
 *
 * 阈值 700 字 / 16 行：长粘贴会占掉半屏，收起后对话流可读；8 行足够看出内容。
 *
 * 用户消息是纯文本气泡（whitespace-pre-wrap），折叠加 Markdown 渲染会改掉
 * 原文的星号与缩进，因此不套 Markdown。
 */
import { useState } from 'react'
import { ChevronRight } from 'lucide-react'

/** 超过多少字判为长消息 */
const COLLAPSED_CHAR_LIMIT = 700
/** 超过多少行判为长消息 */
const COLLAPSED_LINE_LIMIT = 16
/** 收起时保留多少行 */
const PREVIEW_LINES = 8

export default function UserLongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const lines = text.split('\n')
  const tooLong = text.length > COLLAPSED_CHAR_LIMIT || lines.length > COLLAPSED_LINE_LIMIT
  if (!tooLong) return <>{text}</>

  // 单行超长（一整段没有换行）时按字数截，避免"8 行"等于全文
  const preview = lines.length > PREVIEW_LINES
    ? lines.slice(0, PREVIEW_LINES).join('\n')
    : text.slice(0, COLLAPSED_CHAR_LIMIT)
  const chars = text.replace(/\s/g, '').length

  return (
    <>
      {open ? text : preview}
      {!open && <span aria-hidden="true">…</span>}
      <button
        className="user-longtext-toggle"
        onClick={(e) => { e.stopPropagation(); setOpen(v => !v) }}
      >
        <ChevronRight
          size={11}
          style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 140ms ease' }}
        />
        {open ? '收起' : `展开 · ${chars} 字`}
      </button>
    </>
  )
}
