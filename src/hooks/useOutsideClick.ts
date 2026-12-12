import { useEffect, useRef, type RefObject } from 'react'

/** 按下事件的落点是否在目标元素之外；目标还没挂载时不判定为外部点击 */
function hitsOutside(target: HTMLElement | null, node: EventTarget | null): boolean {
  return target != null && node instanceof Node && !target.contains(node)
}

/**
 * 点到目标区域之外就触发回调。
 *
 * 监听挂在 document 的捕获阶段：比冒泡更早看到事件，子元素内部
 * stopPropagation 也拦不住这一层。回调始终读最新引用，调用方传
 * 内联箭头函数时不会让监听反复拆装。
 */
export function useOutsideClick<T extends HTMLElement>(
  targetRef: RefObject<T | null>,
  onOutside: () => void,
  active = true,
): void {
  const callback = useRef(onOutside)
  callback.current = onOutside

  useEffect(() => {
    if (!active) return
    const onPointerDown = (event: Event) => {
      if (hitsOutside(targetRef.current, event.target)) callback.current()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [targetRef, active])
}
