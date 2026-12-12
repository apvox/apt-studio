/**
 * Lightbox —— 文档级图片灯箱
 *
 * 交互约定：
 *   · 灯箱按 **Escape**、**按下遮罩**或**点关闭按钮**关闭，
 *      并**把焦点还给打开者**。
 *   · **加载完成的图片**单击打开文档级灯箱；**加载失败则显示重试控件**。
 *   · **图片打开同一个灯箱** —— 草稿附件、消息图片、工具卡片图库**共用一个**，
 *      所以这个组件不持有任何"来自哪里"的知识，只收 `src`。
 *
 * "把焦点还给打开者"这条不是形式主义：灯箱是**模态**，
 *   不还焦点的话键盘用户关掉灯箱后焦点落在 `<body>`，
 *   Tab 一下会从页面最开头重新走 —— 等于**把他刚才的位置弄丢了**。
 *   实现上靠"**打开时记住 `document.activeElement`，卸载时 focus 回去**"。
 */
import { useEffect, useRef, useState } from 'react'
import { X, RotateCcw } from 'lucide-react'

interface Props {
  src: string
  alt?: string
  /** 仅用于可访问名称，不参与渲染（为缩略图与灯箱提供仅用于展示的图片名称） */
  caption?: string
  onClose: () => void
}

export default function Lightbox({ src, alt, caption, onClose }: Props) {
  const openerRef = useRef<HTMLElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  /** 加载失败 → 显示重试控件 */
  const [failed, setFailed] = useState(false)
  /** 重试靠换一个"代际"参数 —— 同 src 不会重新触发 onError，得让浏览器重新取一次 */
  const [gen, setGen] = useState(0)

  useEffect(() => {
    // 打开时记住打开者；卸载时还回去
    openerRef.current = (document.activeElement as HTMLElement) || null
    // 焦点进灯箱（键盘用户马上能用 Escape）
    closeBtnRef.current?.focus()
    return () => {
      // 元素可能已经不在 DOM 里了（比如切走会话）—— 先判 isConnected
      const el = openerRef.current
      if (el && el.isConnected && typeof el.focus === 'function') el.focus()
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); onClose() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="lb-mask"
      // 按下遮罩关闭。用 onMouseDown 而不是 onClick：
      //   在图片上按下、拖到遮罩上松开 —— onClick 会误判成"点了遮罩"。
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
      role="dialog"
      aria-modal="true"
      aria-label={caption || alt || '图片预览'}
    >
      <button ref={closeBtnRef} className="lb-close" onClick={onClose} title="关闭" aria-label="关闭">
        <X size={16} />
      </button>

      {failed ? (
        /* 加载失败 → 重试控件。不显示破图图标了事 */
        <div className="lb-failed" onMouseDown={(e) => e.stopPropagation()}>
          <div>图片加载失败</div>
          <button className="lb-retry" onClick={() => { setFailed(false); setGen(g => g + 1) }}>
            <RotateCcw size={13} /> 重试
          </button>
        </div>
      ) : (
        <img
          className="lb-img"
          key={gen}
          src={src}
          alt={alt || caption || ''}
          onError={() => setFailed(true)}
          onMouseDown={(e) => e.stopPropagation()}
        />
      )}
    </div>
  )
}
