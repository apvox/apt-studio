import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { revealWithViewTransition } from './lib/view-transition'
import { useLayoutStore } from './stores/layout-store'
import { useThemeStore } from './stores/theme-store'
import { useProjectStore } from './stores/project-store'
import { useAgentStore } from './stores/agent-store'
import { useLockStore } from './stores/lock-store'
import TitleBar from './components/layout/TitleBar'
import StatusBar from './components/layout/StatusBar'
import WorkspacePanels from './components/layout/WorkspacePanels'
import AppDialogs from './components/layout/AppDialogs'
import LockScreen from './components/LockScreen'
import LandingPage from './components/pages/LandingPage'
import { useManuscriptSync } from './hooks/useManuscriptSync'
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts'
import { useAppBoot } from './hooks/useAppBoot'
import { traceAutoOpen, traceBookPath, traceMark } from './services/startup-trace'
import { usePanelWidths } from './hooks/usePanelWidths'
import { useTitlebarBand } from './hooks/useTitlebarBand'
import { useAutoLock } from './hooks/useAutoLock'
import { useProjectShortcuts } from './hooks/useProjectShortcuts'

/**
 * WuQiao 主应用组件。
 *
 * 本文件只做装配：订阅界面事实、挂生命周期 hook、拼落地页 / 工作台两棵树。
 * 宽度管理、标题栏分段测量、自动锁屏、启动初始化、项目快捷键分别收在独立 hook 里；
 * 工作区面板树收在 WorkspacePanels，懒加载弹窗收在 AppDialogs。
 */
export default function App() {
  const sidebarOpen = useLayoutStore(s => s.workspace.sidebar.open)
  const aiPanelOpen = useLayoutStore(s => s.workspace.right.open)
  const bottomPanelOpen = useLayoutStore(s => s.workspace.bottom.open)
  const agentShowHistory = useAgentStore(s => s.showHistory)

  /**
   * 错误边界的自动复位键。
   *
   * 取值故意用会话 id + 消息条数（不是整个消息数组）：
   *   · 返回值是字符串 → zustand 用 Object.is 比，只在条数真变时才重渲染 App，
   *     不会因为流式输出每 80ms 一个新 delta 就把整个 App 拖着重渲染。
   *   · 为什么"条数变化"就够：`resendLast` 会先移除失败的那条助手消息
   *     （agent-store 对应段落），条数一定变 → 边界自动复位 → 不用刷新。
   */
  const agentResetKey = useAgentStore(s => {
    const c = s.conversations.find(x => x.id === s.activeConversationId)
    return `${s.activeConversationId ?? ''}:${c?.messages.length ?? 0}`
  })

  const focusMode = useLayoutStore(s => s.focusMode)
  const motion = useThemeStore(s => s.motion)
  const settingsOpen = useLayoutStore(s => s.dialogs.settings)
  const newProjectOpen = useLayoutStore(s => s.dialogs.newProject)
  const exportOpen = useLayoutStore(s => s.dialogs.export)
  const importNovelOpen = useLayoutStore(s => s.dialogs.importNovel)
  const closeDialog = useLayoutStore(s => s.closeDialog)
  // 只在「真的在开项目」时亮顶部进度条：布尔值，不会随文件读写频繁重渲染。
  const projectLoading = useProjectStore(s => s.loading)
  const isLocked = useLockStore(s => s.isLocked)

  // 启动初始化（主题 / LLM / 最近列表 / 锁屏配置）；返回锁屏配置是否读完
  const lockReady = useAppBoot()
  // 左右侧栏的像素宽度：首帧值、拖拽防抖落盘、窗口尺寸变化后重新应用
  const { aiPanelRef, sidebarPanelRef, initialPanelWidths, onPanelResize } = usePanelWidths()

  const groupRef = useRef<HTMLDivElement>(null)
  // 标题栏分段底色跟着下面三栏走（测量逻辑见 hook 内注释）
  useTitlebarBand(groupRef, { sidebarOpen, aiPanelOpen, agentShowHistory, focusMode })
  // 闲置自动锁屏 + 锁定态掐断工作台输入
  useAutoLock()
  // Cmd/Ctrl+N 新建项目，Cmd/Ctrl+O 打开项目
  useProjectShortcuts()

  // 测量打点：App 首次提交完成（开关关闭时为空操作）
  useEffect(() => {
    traceMark('renderer:app-mounted')
  }, [])

  /**
   * 主页停留时先把助手面板的 chunk 解析掉。
   *
   * 为什么放在这里：AIPanel 是 lazy 的，第一次挂载才去取 chunk + 解析。
   * 而它第一次挂载正好发生在「主页 → 工作台」那次整页揭示里，和 CodeMirror、
   * 侧栏一起抢主线程 —— 用户看到的就是"进编辑区时面板卡一下"。
   * 用 requestIdleCallback 提前解码（空闲时做、最多等 1.2s，不影响主页首帧），
   * 进场时 lazy() 直接命中已加载的模块，只剩挂载本身。
   */
  useEffect(() => {
    type IdleWindow = Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    const w = window as IdleWindow
    let cancelled = false
    const run = () => { if (!cancelled) void import('./components/panels/AIPanel').catch(() => {}) }
    const hasIdle = typeof w.requestIdleCallback === 'function'
    const id = hasIdle
      ? w.requestIdleCallback!(run, { timeout: 1200 })
      : window.setTimeout(run, 300)
    return () => {
      cancelled = true
      if (hasIdle) w.cancelIdleCallback!(id)
      else window.clearTimeout(id)
    }
  }, [])

  // 测量期自动开书：走书架点书卡同一条 store 入口 enterProject，不另造私有链路
  useEffect(() => {
    const book = traceBookPath()
    if (!traceAutoOpen() || !book || !lockReady) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      void useProjectStore.getState().enterProject(book).catch(() => {})
    }, 0)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [lockReady])

  // 主页状态：从 store 读取
  const hasEntered = useLayoutStore((s) => s.hasEntered)
  const setEntered = useLayoutStore((s) => s.setEntered)

  /**
   * 主页 → 工作台：整页快照揭示，而不是让面板宽度做动画。
   * 旧页冻结成一张图，新页（已经是最终布局）淡入；分隔线在快照里静止，不会颤。
   * flushSync 保证新快照拍到的是提交后的 DOM。
   */
  const beginEnter = useCallback(() => {
    if (useLayoutStore.getState().hasEntered) return
    /* 「最近写作」只认真正进去过的书。主页 hero 读这个键，
       而不是 currentProject——新建一本书时 currentProject 立刻就设上了，
       可人还在主页，那本书不该已经算"最近在写"。 */
    try {
      const p = useProjectStore.getState().currentProject?.path
      if (p) localStorage.setItem('wuqiao-last-opened', p.replace(/\\/g, '/'))
    } catch { /* 隐私模式 */ }
    revealWithViewTransition(() => {
      flushSync(() => setEntered(true))
    }, motion)
  }, [setEntered, motion])

  /* 进场后的前 600ms 不挂 panel-slide：
     View Transition 拍「新页」快照时，如果面板正停在动画首帧（被平移出屏幕），
     拍出来会是一张空工作台——那才是真的闪。等过渡结束再允许开关动画。 */
  const [panelsReady, setPanelsReady] = useState(false)
  useEffect(() => {
    if (!hasEntered) return
    // 动效关掉时没有整页揭示等待期，面板立即可用，不再白等 600ms。
    if (!motion) {
      setPanelsReady(true)
      return
    }
    const timer = window.setTimeout(() => setPanelsReady(true), 600)
    return () => window.clearTimeout(timer)
  }, [hasEntered, motion])

  // 切换 body 背景：LandingPage 透明，进入项目后恢复
  useEffect(() => {
    if (hasEntered) {
      document.body.classList.add('project-opened')
    } else {
      document.body.classList.remove('project-opened')
    }
  }, [hasEntered])

  // 书稿快照：书稿栏与状态栏共用的那份数字，刷新归这里管
  useManuscriptSync()

  /* 全窗快捷键（键位可在设置 → 快捷键里改）：左栏 / 助手 / 专注 / 锁屏。
     快捷键必须在代码里有监听，不能只写在 tooltip 里。 */
  useGlobalShortcuts()

  // ===== 项目打开时进场（左栏页签不再被重置） =====
  const currentProjectId = useProjectStore(s => s.currentProject?.id)
  useEffect(() => {
    if (currentProjectId) {
      /* 开书保持当前页签，不强切「目录」：冷启动默认「资料」，
       * 中途换到哪页就一直停在那页（页签存在内存里、不落盘，
       * 所以彻底退出重开又回到资料）。 */
      // 新建项目走这里进场：等 project 真的建好，避免把弹窗拍进快照。
      beginEnter()
    }
  }, [currentProjectId, beginEnter])

  // 加载中
  if (!lockReady) return null

  /* 删功能要连主进程通道、store、CSS 一起删，别留半截；
     也别留下没人引用的孤儿资源。 */

  return (
    <div className="flex flex-col w-full h-full overflow-hidden relative">
      {isLocked && <LockScreen />}
      <TitleBar />
      {projectLoading && <div className="wuqiao-loading-bar" role="progressbar" aria-label="正在加载项目" />}

      {!hasEntered ? (
        /* 新建/打开都不在这里切工作台：新建要先等 currentProjectId 真的变化，
           否则会把「主页 + 新建弹窗」一起拍进过渡快照。 */
        <LandingPage
          onNewProject={() => {
            useLayoutStore.getState().openDialog('newProject')
          }}
          onImportNovel={() => {
            useLayoutStore.getState().openDialog('importNovel')
          }}
          onProjectOpened={beginEnter}
          onEnter={beginEnter}
        />
      ) : (
        <>
          <WorkspacePanels
            sidebarOpen={sidebarOpen}
            aiPanelOpen={aiPanelOpen}
            bottomPanelOpen={bottomPanelOpen}
            agentShowHistory={agentShowHistory}
            focusMode={focusMode}
            panelsReady={panelsReady}
            groupRef={groupRef}
            aiPanelRef={aiPanelRef}
            sidebarPanelRef={sidebarPanelRef}
            initialPanelWidths={initialPanelWidths}
            agentResetKey={agentResetKey}
            onPanelResize={onPanelResize}
          />
          {/* 状态栏：整窗宽，只放四个真实数字（本章/全书/今日/光标）+ AI 状态。
              每一个数都有源（见 StatusBar 文件头）。 */}
          {!focusMode && <StatusBar />}
        </>
      )}

      {/* 对话框 - 放在最外层，不受 hasEntered 限制（懒加载——Suspense fallback null——打开瞬间无感） */}
      <AppDialogs
        settingsOpen={settingsOpen}
        newProjectOpen={newProjectOpen}
        exportOpen={exportOpen}
        importNovelOpen={importNovelOpen}
        onCloseSettings={() => closeDialog('settings')}
        onCloseNewProject={() => closeDialog('newProject')}
        onCloseExport={() => closeDialog('export')}
        onCloseImportNovel={() => closeDialog('importNovel')}
      />
    </div>
  )
}
