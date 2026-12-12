/**
 * BottomPanel — 底部面板（现在只剩「命令」）
 *
 * 作者问「左下角任务日志那个功能，后期也不会有用就砍干净」。
 * 确实没用：那套「任务 / 日志」是通用工作台时代的残留——任务进度在助手对话里
 * （步骤、工具、待办都在聊天气泡上），日志在 ~/.wuqiao/logs/ 里，
 * 底部再摆一份同信息量的视图，只是多一个要维护的界面。
 * 于是任务、日志两个页签连同 TaskRunView / LogsView / 工作流步骤 UI 全删，
 * 底部面板只留真 PTY 终端——它有自己的标题栏，这里不再套一层页签。
 */
import { useState, useEffect } from 'react'
import { useLayoutStore } from '../../stores/layout-store'
import TerminalPanel from './TerminalPanel'

/** 展开时下一帧再挂 DOM，避免与折叠动画同一帧抢布局 */
const OPEN_DELAY_MS = 0
/** 折叠等淡出结束再卸载：与下面透明度动画对齐，动画中途抽走节点会闪一下 */
const CLOSE_DELAY_MS = 300
/** 透明度动画时长（ms），与内联 transition 的 0.25s 保持一致 */
const FADE_MS = 250

export default function BottomPanel() {
  const bottomPanelOpen = useLayoutStore(s => s.workspace.bottom.open)
  const focusMode = useLayoutStore(s => s.focusMode)
  const [visible, setVisible] = useState(bottomPanelOpen)

  useEffect(() => {
    if (bottomPanelOpen) {
      const t = setTimeout(() => setVisible(true), OPEN_DELAY_MS)
      return () => clearTimeout(t)
    }
    const t = setTimeout(() => setVisible(false), CLOSE_DELAY_MS)
    return () => clearTimeout(t)
  }, [bottomPanelOpen])

  if (focusMode) return null
  if (!visible) return null

  return (
    <div
      className="w-full h-full overflow-hidden"
      style={{
        backgroundColor: 'var(--color-panel)',
        opacity: bottomPanelOpen ? 1 : 0,
        transition: `opacity ${FADE_MS / 1000}s ease`,
        pointerEvents: bottomPanelOpen ? 'auto' : 'none',
      }}
    >
      <TerminalPanel />
    </div>
  )
}
