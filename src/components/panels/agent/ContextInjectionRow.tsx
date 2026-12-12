/**
 * ContextInjectionRow — 上下文注入行
 *
 * 结构与样式约定：
 *
 *   [▸] [来源] · [摘要]                    ← 折叠态，一行 24px
 *   ┌────────────────────────────────┐
 *   │ 展开后：22px 左缩进、代码块底色、  │  ← 141px 限高自己滚
 *   │ 11px 等宽、max-height 141px      │
 *   └────────────────────────────────┘
 *
 * 它回答一个之前**看不见**的问题：**模型实际收到了什么**。
 * 只列"有内容可展开"的注入（引用章节、@提及指引等）；
 * 【当前工作区】这类只有书名的运行时事实仍发给模型，但不再作为可展开行出现
 * —— 用户点开只看到"当前小说：212"是零信息。
 */
import { useState } from 'react'
import { ChevronRight, ChevronDown } from 'lucide-react'

export interface InjectionBlock {
  /** 来源名（显示在圆点左边，flex:none 不缩） */
  source: string
  /** 一句话摘要（占满剩余宽度，省略号收尾） */
  summary: string
  /** 展开后的完整正文 */
  body: string
}

export default function ContextInjectionRow({ blocks }: { blocks: InjectionBlock[] }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  if (blocks.length === 0) return null

  return (
    <>
      {blocks.map((b, i) => {
        const open = openIndex === i
        return (
          <div key={b.source + i} className="ctx-inj" data-open={open ? '' : undefined}>
            <button
              type="button"
              className="ctx-inj-header"
              aria-expanded={open}
              onClick={() => setOpenIndex(open ? null : i)}
              title={open ? '收起' : '展开看完整内容'}
            >
              {open
                ? <ChevronDown size={12} strokeWidth={1.8} className="ctx-inj-chevron" />
                : <ChevronRight size={12} strokeWidth={1.8} className="ctx-inj-chevron" />}
              <span className="ctx-inj-source">{b.source}</span>
              <span className="ctx-inj-sep" aria-hidden="true" />
              <span className="ctx-inj-summary">{b.summary}</span>
            </button>
            {open && <pre className="ctx-inj-body">{b.body}</pre>}
          </div>
        )
      })}
    </>
  )
}
