/**
 * useAutoLock — 闲置自动锁屏 + 锁定态掐断工作台输入。
 *
 * 三段 effects 顺序固定，不合并：
 *   ① 活动监听 + 定时检查（autoLockMinutes ≤ 0 时不挂）
 *   ② 进入锁定时重置闲置计时（否则刚锁完又按旧时间马上判超时）
 *   ③ 锁定后在捕获阶段拦键盘 / 滚轮（快捷键监听都在 window 上，遮罩挡不住它们）
 */
import { useCallback, useEffect, useRef } from 'react'

import { useLockStore } from '../stores/lock-store'

/** 计闲置时长听哪些活动事件 */
const ACTIVITY_EVENTS: Array<keyof WindowEventMap> = ['mousemove', 'keydown', 'mousedown', 'touchstart', 'wheel']
/** 闲置检查间隔（ms） */
const IDLE_CHECK_INTERVAL_MS = 10_000

export function useAutoLock(): void {
  const autoLockMinutes = useLockStore(s => s.autoLockMinutes)
  const isLocked = useLockStore(s => s.isLocked)
  const lastActivityRef = useRef<number>(0)

  useEffect(() => { lastActivityRef.current = Date.now() }, [])

  const resetIdleTimer = useCallback(() => {
    lastActivityRef.current = Date.now()
  }, [])

  // ① 监听用户活动，超时则锁定
  useEffect(() => {
    if (autoLockMinutes <= 0) return // 自动锁屏已关闭

    const onActivity = () => resetIdleTimer()
    ACTIVITY_EVENTS.forEach((evt) => window.addEventListener(evt, onActivity, { passive: true }))

    const checkInterval = setInterval(() => {
      const idleMs = Date.now() - lastActivityRef.current
      const timeoutMs = autoLockMinutes * 60 * 1000
      if (idleMs >= timeoutMs && !useLockStore.getState().isLocked) {
        useLockStore.getState().lock()
      }
    }, IDLE_CHECK_INTERVAL_MS)

    return () => {
      ACTIVITY_EVENTS.forEach((evt) => window.removeEventListener(evt, onActivity))
      clearInterval(checkInterval)
    }
  }, [autoLockMinutes, resetIdleTimer])

  // ② 锁屏时清除闲置计时器
  useEffect(() => {
    if (isLocked) {
      resetIdleTimer()
    }
  }, [isLocked, resetIdleTimer])

  // ③ 锁屏时把工作台的键盘入口全掐掉（只允许锁屏内部的输入）
  useEffect(() => {
    if (!isLocked) return
    const block = (e: Event) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-lock-screen]')) return
      // 键盘/滚轮不再落到工作台；锁定态只允许锁屏内部的输入
      if (e.type === 'keydown' || e.type === 'keyup') {
        e.stopPropagation()
        e.preventDefault()
      } else if (e.type === 'wheel') {
        e.stopPropagation()
        e.preventDefault()
      }
    }
    window.addEventListener('keydown', block, true)
    window.addEventListener('keyup', block, true)
    window.addEventListener('wheel', block, { capture: true, passive: false })
    return () => {
      window.removeEventListener('keydown', block, true)
      window.removeEventListener('keyup', block, true)
      window.removeEventListener('wheel', block, { capture: true } as EventListenerOptions)
    }
  }, [isLocked])
}
