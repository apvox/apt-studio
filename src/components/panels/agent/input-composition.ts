/**
 * 输入法（IME）组词守卫。
 *
 * 组词时按回车是"上屏选词"，不是"发送"。
 * Chrome 在 compositionend 之后**还会再派发一次 keydown**（那时 isComposing 已经是 false），
 * 所以要多记一个"刚结束组词"的标记，把紧随其后的那一次按键吃掉，keyup 时清掉。
 *
 * 从 AgentInputBox 抽出：两个 ref + 三个 composition 回调 + 守卫判断是同一套机制，
 * 留在组件里会和菜单导航、回车投递挤在一个 onKeyDown 里。
 */
import { useCallback, useMemo, useRef } from 'react'

/** 守卫判断只需要事件上的这两个字段，不绑死具体键盘事件类型 */
interface GuardEvent {
  nativeEvent: { isComposing: boolean }
  keyCode: number
}

interface CompositionGuard {
  /** 本次按键是否被组词期间吞掉（被吞的键不再进菜单导航/发送逻辑） */
  isGuarded: (event: GuardEvent) => boolean
  /** 挂到 textarea 的 composition / keyup 回调 */
  compositionHandlers: {
    onCompositionStart: () => void
    onCompositionEnd: () => void
    onKeyUp: () => void
  }
}

export function useCompositionGuard(): CompositionGuard {
  const composingRef = useRef(false)
  const compositionJustEndedRef = useRef(false)

  /* 两个 ref 是稳定的，所以这里可以给出一个**引用稳定**的对象：
     调用方会把它放进 useCallback 的依赖里（对话框、锁屏、设置页都这么做），
     每次渲染重造一份会让那些回调全部失效。 */
  const isGuarded = useCallback((event: GuardEvent): boolean => {
    /* keyCode 229 是旧引擎在组词时不设 isComposing 的兜底 */
    if (composingRef.current || compositionJustEndedRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      compositionJustEndedRef.current = false
      return true
    }
    return false
  }, [])

  const compositionHandlers = useMemo(() => ({
    onCompositionStart: () => { composingRef.current = true },
    onCompositionEnd: () => { composingRef.current = false; compositionJustEndedRef.current = true },
    onKeyUp: () => { compositionJustEndedRef.current = false },
  }), [])

  return useMemo(() => ({ isGuarded, compositionHandlers }), [isGuarded, compositionHandlers])
}
