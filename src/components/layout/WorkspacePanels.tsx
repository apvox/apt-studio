/**
 * WorkspacePanels — 进入工作台后的工作区树：活动栏 + 可拖拽三栏（侧栏 / 编辑区 / 右栏）
 * + 底部面板 + 助手把手。
 *
 * 这里只负责布局拼装；状态、宽度管理、测量 effect 都在 App 侧的 hook 里。
 * 面板顺序固定为「正文 | 历史 | 助手」：历史贴着助手，不夹在正文和助手中间。
 */
import { Suspense, lazy, useEffect, useState, type RefObject } from 'react'
import { Panel, Group as PanelGroup, Separator as PanelResizeHandle, usePanelRef } from 'react-resizable-panels'

import {
  SIDEBAR_BASE_MIN,
  SIDEBAR_BASE_MAX,
  AI_PANEL_BASE_MIN,
  AI_PANEL_BASE_MAX,
} from '../../stores/layout-store'
import { useThemeStore } from '../../stores/theme-store'
import LeftActivityRail from './LeftActivityRail'
import RightPanelHandle from './RightPanelHandle'
import Sidebar from '../panels/Sidebar'
import AgentHistorySidebar from '../panels/agent/AgentHistorySidebar'
import EditorArea from '../panels/EditorArea'
import { ErrorBoundary } from '../ErrorBoundary'
import FadingPanel from './FadingPanel'
import type { PanelWidths, ResizablePanelKind } from '../../hooks/usePanelWidths'

/**
 * 两个侧面板是各自的重活：助手整棵树带着品牌图标库，终端带着 xterm。
 * 它们只在面板真的展开时才渲染，所以在这里切成独立 chunk——
 * 工作台 chunk 不必为了一个没打开的面板去解析它们。
 */
const AIPanel = lazy(() => import('../panels/AIPanel'))
const BottomPanel = lazy(() => import('../panels/BottomPanel'))

/** 面板 chunk 未就绪时的占位：与面板同底色同尺寸，滑入动画不会拍出一块白 */
function PanelSkeleton() {
  return <div className="h-full w-full" style={{ backgroundColor: 'var(--color-sidebar)' }} />
}

/** 退场收缩时长：与 index.css 里 `.is-closing` 的 flex-grow 过渡保持一致 */
const PANEL_EXIT_MS = 180

/**
 * 面板「在场」状态：关闭时不立刻卸载，先留 DOM 让宽度收缩一档。
 *
 * 为什么不在布局层直接做宽度过渡：面板宽度是 flex-grow，宽度一动编辑区每帧重排；
 * 这里只让**正在关闭的那一块**收缩 180ms（`flex-grow → 0`），编辑区跟着平滑长回来，
 * 结束后再卸载。动效关掉（设置 → 外观）时立即卸载，不做任何等待。
 *
 * `mounted` 用「当前打开 或 上一帧还在」表达：关闭期间保持挂载，
 * 若用户在收缩途中又打开，effect 的 cleanup 会清掉计时器，面板原地复活。
 */
function usePanelPresence(open: boolean, motion: boolean): { mounted: boolean; closing: boolean } {
  const [mounted, setMounted] = useState(open)
  const [closing, setClosing] = useState(false)

  useEffect(() => {
    if (open) {
      setMounted(true)
      setClosing(false)
      return
    }
    if (!motion) {
      setMounted(false)
      setClosing(false)
      return
    }
    setClosing(true)
    const timer = window.setTimeout(() => {
      setClosing(false)
      setMounted(false)
    }, PANEL_EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [open, motion])

  return { mounted: open || mounted, closing: !open && closing }
}

interface WorkspacePanelsProps {
  sidebarOpen: boolean
  aiPanelOpen: boolean
  bottomPanelOpen: boolean
  agentShowHistory: boolean
  focusMode: boolean
  panelsReady: boolean
  groupRef: RefObject<HTMLDivElement | null>
  aiPanelRef: ReturnType<typeof usePanelRef>
  sidebarPanelRef: ReturnType<typeof usePanelRef>
  initialPanelWidths: PanelWidths
  agentResetKey: string
  onPanelResize: (which: ResizablePanelKind, ps: { inPixels: number }) => void
}

export default function WorkspacePanels({
  sidebarOpen,
  aiPanelOpen,
  bottomPanelOpen,
  agentShowHistory,
  focusMode,
  panelsReady,
  groupRef,
  aiPanelRef,
  sidebarPanelRef,
  initialPanelWidths,
  agentResetKey,
  onPanelResize,
}: WorkspacePanelsProps) {
  /* 面板退场动画：动效开、且不是专注模式时才有；
     专注模式会做整页揭示，那 180ms 留在快照里会拍到一块多余的面板，所以直接不挂。 */
  const motion = useThemeStore(s => s.motion)
  const sidebar = usePanelPresence(sidebarOpen && !focusMode, motion && !focusMode)
  const ai = usePanelPresence(aiPanelOpen && !focusMode, motion && !focusMode)
  const history = usePanelPresence(aiPanelOpen && agentShowHistory && !focusMode, motion && !focusMode)
  const bottom = usePanelPresence(bottomPanelOpen, motion)

  return (
    /* relative：助手收起后的"刘海"把手 absolute 挂在这条工作区右缘中间 */
    <div className="flex flex-1 overflow-hidden min-h-0 relative">
      {/* 活动栏最左（UI 稿结构）：书架 / 目录 / 资料 / 知识库 —— 任务/命令在底部一组。
          助手不在这里：右栏收起后那条竖书签就是它的把手。 */}
      {!focusMode && <LeftActivityRail />}
      {/* 外层用侧边栏色做底——编辑区上下间隙是 panel 色层次，不空虚 */}
      {/* size props 数字=像素、字符串=百分比——必须用字符串（百分比语义）。
          minSize 传数字会被当成像素，几乎没限制，挤压问题会被藏住。 */}
      <PanelGroup orientation="vertical" className="flex-1" style={{ backgroundColor: 'var(--color-sidebar)' }}>
        <Panel id="top" defaultSize="75" minSize="30">
          {/* autoSave：用户拖过面板之后**记住他拖的大小**，
              下次打开还是他调好的样子。没有它的话每次重开都回到默认值，拖了等于白拖。
              ★ 首次打开（没有存过值）时，左右侧栏都落在各自的最小值上。 */}
          <PanelGroup orientation="horizontal" className="flex-1 h-full" elementRef={groupRef}>
            {/* ① 左栏：书稿（目录 / 资料 / 知识库）。
                顺序是「翻资料 → 写 → 叫 AI」，所以在编辑区左边。
                宽度下限见 layout-store 里的基准常量。 */}
            {sidebar.mounted && !focusMode && (
              <>
                <FadingPanel id="sidebar" animate={panelsReady} className={sidebar.closing ? 'is-closing' : undefined} defaultSize={initialPanelWidths.sidebar} minSize={SIDEBAR_BASE_MIN} maxSize={SIDEBAR_BASE_MAX} collapsedSize="0" panelRef={sidebarPanelRef} onResize={ps => { if (!sidebar.closing) onPanelResize('sidebar', ps) }}>
                  <ErrorBoundary fallbackLabel="侧边栏渲染失败">
                    <Sidebar />
                  </ErrorBoundary>
                </FadingPanel>
                {!sidebar.closing && <PanelResizeHandle className="resize-handle-single" />}
              </>
            )}
            {/* ② 编辑区：**不写 defaultSize**。两侧栏都按像素定了，剩下多少全给它。
                写死百分比会和像素值打架（窗口变宽时把侧栏又撑开）。 */}
            <Panel id="editor" minSize={480}>
              <ErrorBoundary fallbackLabel="编辑区渲染失败">
                <EditorArea />
              </ErrorBoundary>
            </Panel>
            {/* ③ 右栏：对话历史（可选）→ 助手。
                顺序是「正文 | 历史 | 助手」——历史贴着助手，不夹在正文和助手中间。 */}
            {history.mounted && !focusMode && (
              <>
                {!history.closing && <PanelResizeHandle className="resize-handle-single" />}
                {/* 首次打开落在最小值（数字=像素，和 minSize 一致）。
                    用户拖过之后由 layout-store 里的**像素值**恢复。 */}
                <Panel id="history-panel" className={`${panelsReady ? 'panel-slide' : ''}${history.closing ? ' is-closing' : ''}`} defaultSize={140} minSize={140} collapsedSize={0}>
                  <ErrorBoundary fallbackLabel="历史面板渲染失败">
                    <AgentHistorySidebar />
                  </ErrorBoundary>
                </Panel>
              </>
            )}
            {ai.mounted && !focusMode && (
              <>
                {!ai.closing && <PanelResizeHandle className="resize-handle-single" />}
                {/* 首次打开落在最小值（同上），拖过之后按 layout-store 的像素值恢复。
                    ⚠️ `minSize`（像素）和 `defaultSize`（百分比）要先换算再定，
                      下限大于默认值会静默改变布局，光看代码看不出来。 */}
                <FadingPanel id="ai-panel" animate={panelsReady} className={ai.closing ? 'is-closing' : undefined} defaultSize={initialPanelWidths.ai} minSize={AI_PANEL_BASE_MIN} maxSize={AI_PANEL_BASE_MAX} collapsedSize={0} panelRef={aiPanelRef} onResize={ps => { if (!ai.closing) onPanelResize('ai', ps) }}>
                  <ErrorBoundary fallbackLabel="AI 面板渲染失败" resetKey={agentResetKey}>
                    {/* 右栏只有助手对话，不再挂第二套内容页签 */}
                    <Suspense fallback={<PanelSkeleton />}>
                      <AIPanel />
                    </Suspense>
                  </ErrorBoundary>
                </FadingPanel>
              </>
            )}
          </PanelGroup>
        </Panel>
        {/* 底部面板关闭时完全消失（不占空间），打开时才出现 */}
        {bottom.mounted && (
          <>
            {!bottom.closing && <PanelResizeHandle className="resize-handle-single" />}
            <FadingPanel id="bottom" fixedScale={false} animate={panelsReady} className={bottom.closing ? 'is-closing' : undefined} defaultSize="25" minSize="8">
              {/* 终端面板里是 xterm：打开底部面板才加载 */}
              <Suspense fallback={<PanelSkeleton />}>
                <BottomPanel />
              </Suspense>
            </FadingPanel>
          </>
        )}
      </PanelGroup>
      {/* 助手收起后的右侧竖书签（否则"助手在哪"只能靠记快捷键） */}
      {!focusMode && <RightPanelHandle />}
    </div>
  )
}
