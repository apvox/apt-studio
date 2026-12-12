/**
 * 浮层菜单（@ 提及 / / 命令）共用的定位与键盘导航。
 *
 * 锚点测量、光标回绕、window 级 keydown 订阅与退订收成一份纯机制，
 * 行内容与文案仍留在各自组件里。
 *
 * 保留的易错细节：
 *   · 锚点只在挂载后量一次 —— 输入卡片本身不随菜单位置移动，重测没有意义；
 *   · 查询词一变，光标回到第一项；用 effect 而不是渲染期改 state；
 *   · 订阅挂在 window 上（焦点一直在编辑器里，菜单本身不接键盘），
 *     卸载时退订；
 *   · 上下键在首尾回绕，回车选定当前项，Esc 关闭菜单且不动草稿。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

interface PopupAnchorPosition {
  bottom: number
  left: number
}

/** 菜单浮层的落点（未量到父级时退回调用方给的 position，再退回 CSS 兜底值） */
interface PopupStyle {
  left: number
  bottom: number | string
}

/**
 * 量父级矩形得到 fixed 定位。menuRef 指向菜单根节点，
 * 父级就是它在组件树里的上一层（输入卡片内部）。
 */
export function usePopupAnchor(position?: PopupAnchorPosition) {
  const menuRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<PopupAnchorPosition | null>(null)

  useLayoutEffect(() => {
    const parent = menuRef.current?.parentElement
    if (!parent) return
    const rect = parent.getBoundingClientRect()
    anchorRef.current = { left: rect.left, bottom: window.innerHeight - rect.top + 4 }
  }, [])

  const style: PopupStyle = {
    left: anchorRef.current?.left ?? position?.left ?? 0,
    bottom: anchorRef.current?.bottom ?? position?.bottom ?? 'calc(100% + 4px)',
  }
  return { menuRef, style }
}

interface PopupListOptions {
  /** 候选项数量 */
  count: number
  /** 回车/点选第 index 项（由调用方取具体条目） */
  onPick: (index: number) => void
  onClose: () => void
  /** 查询词：变化时光标归位 */
  resetKey: unknown
}

/** 列表光标 + 键盘导航；返回的 setCursor 供鼠标悬停同步高亮 */
export function usePopupList({ count, onPick, onClose, resetKey }: PopupListOptions) {
  const [cursor, setCursor] = useState(0)

  // 换关键词就把光标挪回第一项
  useEffect(() => {
    setCursor(0)
  }, [resetKey])

  const onKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (count === 0) return
      const last = count - 1
      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault()
          setCursor(index => (index >= last ? 0 : index + 1))
          break
        case 'ArrowUp':
          event.preventDefault()
          setCursor(index => (index <= 0 ? last : index - 1))
          break
        case 'Enter':
          event.preventDefault()
          onPick(cursor)
          break
        case 'Escape':
          event.preventDefault()
          onClose()
          break
        default:
      }
    },
    [count, cursor, onPick, onClose],
  )

  useEffect(() => {
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onKeyDown])

  return { cursor, setCursor }
}
