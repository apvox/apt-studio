/**
 * usePanelWidths — 左右两个侧栏的像素宽度管理：首帧值、拖拽期 ref 缓冲、松手防抖落盘、
 * 窗口尺寸变化后按像素重新声明意图。
 *
 * 为什么宽度要自管像素（背景见 layout-store 的 AI_PANEL_BASE_MIN 说明）：
 *   react-resizable-panels 的 autoSave 存百分比；像素制 minSize 在更小的 group 里
 *   会占更大百分比，来回缩放 / 改窗口就会把侧栏慢慢"漂宽"。这里只在用户真拖分隔线时
 *   把像素意图写进 store，窗口变尺寸后按像素重新应用一次。
 */
import { useEffect, useRef, useState } from 'react'
import { usePanelRef } from 'react-resizable-panels'

import { useThemeStore } from '../stores/theme-store'
import {
  useLayoutStore,
  AI_PANEL_BASE_MIN,
  AI_PANEL_BASE_MAX,
  SIDEBAR_BASE_MIN,
  SIDEBAR_BASE_MAX,
} from '../stores/layout-store'

/** 松手后延迟多久把拖拽宽度合并写进 store（拖拽期间只写 ref，避免每帧整树重渲染） */
const PERSIST_DEBOUNCE_MS = 160

export type ResizablePanelKind = 'ai' | 'sidebar'

export interface PanelWidths {
  ai: number
  sidebar: number
}

function clampToRange(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function usePanelWidths() {
  const aiPanelRef = usePanelRef()
  const sidebarPanelRef = usePanelRef()
  const resizeRightPanel = useLayoutStore(s => s.resizeRightPanel)
  const resizeSidebar = useLayoutStore(s => s.resizeSidebar)
  // 依赖数组里保留 uiScale：缩放这一路由它驱动；缩放走字号轴、视口不动，
  // 留着不影响行为，删掉反而会在缩放链路回潮时漏跑。
  const uiScale = useThemeStore(s => s.zoom)

  // 首帧就用持久化的像素宽度，而不是「先按最小值挂载、等 effect 再 resize」——
  // 后者会先渲染一帧窄的、下一帧撑开，就是进入工作台时那下"乱颤"的来源之一。
  // clamp 是必要的：持久化值可能超出当前 min/max。
  const [initialPanelWidths] = useState<PanelWidths>(() => {
    const layout = useLayoutStore.getState()
    return {
      ai: clampToRange(layout.workspace.right.width, AI_PANEL_BASE_MIN, AI_PANEL_BASE_MAX),
      sidebar: clampToRange(layout.workspace.sidebar.width, SIDEBAR_BASE_MIN, SIDEBAR_BASE_MAX),
    }
  })

  /* 拖拽期的宽度只写 ref，不写 store。onResize 是每帧回调，每帧写 store 会让
   * 整棵 App 每帧重渲染；拖拽期间只改 ref，松手防抖后合并写一次。面板本身由库
   * 直接改 flex-grow，不依赖这次 store 更新，不会失去跟随。 */
  const widthRef = useRef(initialPanelWidths)
  const widthPersistTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const onPanelResize = (which: ResizablePanelKind, ps: { inPixels: number }) => {
    /* 只有「真的有分隔线被按住」时才把它当成用户意图。
       程序化收放侧栏、窗口 resize、库自己做 minSize 修正时 onResize 也会触发，
       那些值不是用户拖的，写进 store 只会造成「收左边、右边莫名变宽」的漂移。 */
    if (!document.querySelector('.resize-handle-single[data-separator="active"]')) return
    widthRef.current[which] = ps.inPixels
    if (widthPersistTimer.current) clearTimeout(widthPersistTimer.current)
    widthPersistTimer.current = setTimeout(() => {
      resizeRightPanel(widthRef.current.ai)
      resizeSidebar(widthRef.current.sidebar)
    }, PERSIST_DEBOUNCE_MS)
  }

  // 卸载时清掉待写入的宽度（避免 HMR 后定时器还去写一个旧 store 引用）
  useEffect(() => () => {
    if (widthPersistTimer.current) clearTimeout(widthPersistTimer.current)
  }, [])

  // 窗口尺寸变化后按像素重新声明意图。
  // 刻意不做三件事：挂载时补打一次（defaultSize 已是持久化像素值）、挂 ResizeObserver
  // （会和布局互相回调形成抖动）、150ms 二次补打（库自己会把 minSize 修正写回）。
  useEffect(() => {
    let raf = 0
    const put = () => {
      try {
        aiPanelRef.current?.resize(widthRef.current.ai)
        sidebarPanelRef.current?.resize(widthRef.current.sidebar)
      } catch { /* 面板没挂载（折叠/焦点模式）时忽略 */ }
    }
    const onWindowResize = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(put)
    }
    window.addEventListener('resize', onWindowResize)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', onWindowResize)
    }
  }, [aiPanelRef, sidebarPanelRef, uiScale])

  return { aiPanelRef, sidebarPanelRef, initialPanelWidths, onPanelResize }
}
