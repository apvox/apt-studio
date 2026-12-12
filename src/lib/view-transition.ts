/**
 * 页面级 View Transition 的窄封装。
 *
 * 「主页 → 工作台」是两棵完全不同的树（LandingPage 对 PanelGroup）。直接
 * setState 会让旧页在同一帧消失、新页瞬间出现，像幻灯片硬切。
 * View Transition 先给旧页拍快照，等新 DOM 提交后再拍一张，两张图交叉揭示；
 * 布局在快照前已算完，分隔线与面板宽度不会跟着动画颤。
 *
 * 必须同步提交：
 *   startViewTransition 的回调返回后立刻抓新快照。React 的 setState 是异步的，
 *   不 flushSync 会拍到未更新的 DOM（等于没过渡）。调用方在回调里 flushSync。
 *
 * 降级：浏览器不支持或 API 抛错时直接 commit，宁可硬切也不白屏。
 */
type ViewTransitionHandle = {
  finished: Promise<void>
  skipTransition?: () => void
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (callback: () => void) => ViewTransitionHandle
}

export function revealWithViewTransition(commit: () => void, enabled = true): void {
  const doc = document as ViewTransitionDocument
  // 应用内「界面动效」关掉时直接提交：不做整页快照，也不留 170ms 的淡入。
  if (!enabled || typeof doc.startViewTransition !== 'function') {
    commit()
    return
  }

  try {
    const transition = doc.startViewTransition(() => {
      commit()
    })
    // 过渡被下一次导航打断时 finished 会 reject；这里吞掉，避免 unhandled rejection。
    void transition.finished.catch(() => {})
  } catch {
    // 有些环境（窗口隐藏、正在卸载）会直接抛错，退回硬切。
    commit()
  }
}
