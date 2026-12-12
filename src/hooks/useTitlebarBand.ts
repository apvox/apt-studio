/**
 * useTitlebarBand — 标题栏分段底色的宽度测量。
 *
 * 标题栏底色跟着下面三栏走，而不是横贯一条统一的"帽子"：贴左边缘的是左栏
 * （活动栏 + 侧栏），贴右边缘的是右栏（历史 + 助手），中间给正文。宽度不写死，
 * 直接量 PanelGroup 里真实渲染出来的面板；拖分隔线时 ResizeObserver 跟着改，
 * 标题栏不会滞后半拍。
 *
 * 三道保险：① 立刻量一次；② 下一帧再量（库会把 minSize 修正写回，首帧前宽度还是旧的）；
 * ③ 160ms 再补一次（面板进场动画 / flushSync 之后布局才定型）。
 */
import { useEffect, type RefObject } from 'react'

import { useLayoutStore } from '../stores/layout-store'

/** 进场动画结束后的补测量延时（ms） */
const BAND_RECHECK_MS = 160

interface BandDeps {
  sidebarOpen: boolean
  aiPanelOpen: boolean
  agentShowHistory: boolean
  focusMode: boolean
}

export function useTitlebarBand(
  groupRef: RefObject<HTMLDivElement | null>,
  { sidebarOpen, aiPanelOpen, agentShowHistory, focusMode }: BandDeps,
): void {
  const hasEntered = useLayoutStore(s => s.hasEntered)

  useEffect(() => {
    const group = groupRef.current
    if (!group || !hasEntered) return
    const root = document.documentElement

    const apply = () => {
      /* 标题栏铺满**整个窗口**，所以这里的坐标必须是窗口坐标，
         不能再减 `group.left` —— 活动栏是 PanelGroup 外面的兄弟节点（46px），
         减掉它相当于把左栏右边界往左挪 46px，标题栏的分段会跟下面的侧栏错开。 */
      const vw = window.innerWidth
      const all = (sel: string) => Array.from(group.querySelectorAll<HTMLElement>(sel))

      /* 按**内容根节点**量，不按 panel 外壳：
         panel 上带不带 data 属性是库的实现细节（id 还会被它主动删掉），
         而这三个根节点是我们自己写的，选择器稳定。
         同名节点可能有不止一个（面板收起又打开会留下旧的），取最靠外的那个。 */
      let leftEdge = 0
      for (const el of all('.st-side')) {
        leftEdge = Math.max(leftEdge, el.getBoundingClientRect().right)
      }
      const rail = document.querySelector('.st-rail') as HTMLElement | null
      const railW = rail ? rail.getBoundingClientRect().width : 0
      if (!leftEdge) leftEdge = railW

      /* 右栏起点：历史栏和助手里最靠左的那条。
         不能只取 `querySelector('.wuqiao-fixed-scale')`：那套 class 左栏也带
         （FadingPanel 默认就给），先命中的会是侧栏，量出来的右栏宽度接近整窗，
         标题栏底色会被整条盖成右栏色。 */
      let rightStart = vw
      for (const el of [...all('[data-wq-col="history"]'), ...all('[data-wq-col="agent"]')]) {
        rightStart = Math.min(rightStart, el.getBoundingClientRect().left)
      }
      if (rightStart >= vw) rightStart = vw

      root.style.setProperty('--wq-left-w', `${Math.round(Math.max(0, Math.min(leftEdge, vw)))}px`)
      root.style.setProperty('--wq-rail-w', `${Math.round(Math.max(0, Math.min(railW, leftEdge)))}px`)
      root.style.setProperty('--wq-right-w', `${Math.round(Math.max(0, vw - rightStart))}px`)
    }

    apply()
    const raf = requestAnimationFrame(apply)
    const timer = window.setTimeout(apply, BAND_RECHECK_MS)

    const ro = new ResizeObserver(apply)
    ro.observe(group)
    const observeKids = () => { for (const el of Array.from(group.children)) ro.observe(el) }
    observeKids()

    // 侧栏/历史栏是挂载/卸载切换的，子节点一变就要重新挂观察
    const mo = new MutationObserver(() => { observeKids(); apply() })
    mo.observe(group, { childList: true })
    window.addEventListener('resize', apply)

    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
      window.removeEventListener('resize', apply)
      ro.disconnect()
      mo.disconnect()
    }
  }, [groupRef, hasEntered, sidebarOpen, aiPanelOpen, agentShowHistory, focusMode])
}
