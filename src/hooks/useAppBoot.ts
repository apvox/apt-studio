/**
 * useAppBoot — 应用启动期的一次性初始化。
 *
 * 做的事：主题水合 → LLM 模型装载 → 最近项目列表 → Agent API 桥登记；
 * 挂 Ctrl+0 重置缩放、Ctrl+滚轮缩放；并入历史缩放档位；读锁屏配置（有密码则启动即锁）。
 * 返回 lockReady：锁屏配置读完之前界面不渲染（避免先露工作台再闪锁屏）。
 */
import { useEffect, useState } from 'react'

import { useThemeStore, migrateLegacyZoomLevel } from '../stores/theme-store'
import { useLLMStore } from '../stores/llm-store'
import { useProjectStore } from '../stores/project-store'
import { useLockStore } from '../stores/lock-store'
import { host } from '../services/ipc-client'
import { registerAgentAPIBridge } from '../services/agent-api-bridge'

/** Ctrl+滚轮每格缩放幅度 */
const WHEEL_ZOOM_STEP = 0.05

export function useAppBoot(): boolean {
  const rehydrate = useThemeStore(s => s.rehydrate)
  const initLLM = useLLMStore(s => s.load)
  const refreshRecentList = useProjectStore(s => s.refreshRecentList)
  const checkHasPassword = useLockStore(s => s.checkHasPassword)
  const loadAutoLockMinutes = useLockStore(s => s.loadAutoLockMinutes)
  const [lockReady, setLockReady] = useState(false)

  useEffect(() => {
    rehydrate()
    initLLM()
    refreshRecentList()
    registerAgentAPIBridge()

    // 专注模式 / 锁屏已由 useGlobalShortcuts 统一处理（capture 阶段，键位可在设置里改），
    // 这里再 toggle 一次会互相抵消；Ctrl+L 也归它，没设密码时不能把界面锁死。
    const onFocusKey = (e: KeyboardEvent) => {
      if (useLockStore.getState().isLocked) return
      // Ctrl+0 重置缩放：走 theme-store（全应用唯一的缩放真源），不另调 ipc.setZoomLevel
      //   也不写 'wuqiao-zoom-level'。两套缩放各存各的会互相把对方覆盖掉。
      if (e.ctrlKey && e.key === '0') {
        e.preventDefault()
        useThemeStore.getState().resetZoom()
      }
    }
    window.addEventListener('keydown', onFocusKey)

    // Ctrl+滚轮 缩放
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault()
        const step = e.deltaY > 0 ? -WHEEL_ZOOM_STEP : WHEEL_ZOOM_STEP
        useThemeStore.getState().resizeZoom(useThemeStore.getState().zoom + step)
      }
    }
    window.addEventListener('wheel', onWheel, { passive: false })

    if (host.online) {
      // 缩放档位的唯一真源是 theme-store（zustand persist），不要再写 localStorage
      //   'wuqiao-zoom-level'——两份状态会长期共存、互相覆盖。
      migrateLegacyZoomLevel()
    }

    // 加载锁屏配置：有密码则启动时自动锁定
    Promise.all([checkHasPassword(), loadAutoLockMinutes()]).then(([hasPwd]) => {
      if (hasPwd) {
        useLockStore.getState().lock()
      }
      setLockReady(true)
    })

    return () => {
      window.removeEventListener('keydown', onFocusKey)
      window.removeEventListener('wheel', onWheel)
    }
  }, [rehydrate, initLLM, refreshRecentList, checkHasPassword, loadAutoLockMinutes])

  return lockReady
}
