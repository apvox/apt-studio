/**
 * useGlobalShortcuts — 全窗快捷键。
 *
 * 键位不再写死在这里：默认值在 `src/shared/shortcut-map.ts`，用户可在
 * 设置 → 快捷键 里改；本文件只负责「命中哪个动作 → 调哪个 store」。
 *
 * 三个必须做对的细节：
 *  1. **capture: true**：CodeMirror 自己也会监听 keydown（正文有 contenteditable），
 *     冒泡阶段在编辑器里可能被它先吃掉或提前 preventDefault。捕获阶段先拿。
 *  2. **不跳过输入框**：Ctrl+J 的价值就是"正在写正文时叫助手"，
 *     如果像普通输入快捷键那样跳过 contenteditable，等于没做。
 *     这些组合键在输入框里本来也不产生字符，不会和打字冲突。
 *  3. 录键时不响应：设置页正在录新组合键（`capturingId`），这时任何全局动作
 *     都不能触发——否则录 Ctrl+J 会当场把面板开了。
 *  4. 锁屏时一律不响应（锁屏界面不许被快捷键绕过）。
 */
import { useEffect } from 'react'
import { useLayoutStore } from '../stores/layout-store'
import { useLockStore } from '../stores/lock-store'
import { useShortcutStore } from '../stores/shortcut-store'
import { matchesBinding, type ShortcutId } from '../shared/shortcut-map'

export function useGlobalShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const shortcut = useShortcutStore.getState()
      if (shortcut.capturingId) return
      if (useLockStore.getState().isLocked) return
      if (e.repeat) return

      const bindings = shortcut.bindings
      const hit = (id: ShortcutId) => matchesBinding(e, bindings[id])
      const layout = useLayoutStore.getState()

      // 助手开 / 合（工作台里才有意义；主页上没有右栏）
      if (hit('toggleAgent')) {
        if (!layout.hasEntered) return
        e.preventDefault()
        e.stopPropagation()
        layout.togglePanel('right')
        return
      }

      // 左栏开 / 合
      if (hit('toggleSidebar')) {
        if (!layout.hasEntered || layout.focusMode) return
        e.preventDefault()
        e.stopPropagation()
        layout.togglePanel('sidebar')
        return
      }

      /* 底部终端开 / 合。
         动作与活动栏那颗「命令（终端）」按钮**完全同源**（selectBottomTab）：
         已开在同一页签就收起，开着别的页签就切过去——不另存一份"终端是否打开"。 */
      if (hit('toggleTerminal')) {
        if (!layout.hasEntered || layout.focusMode) return
        e.preventDefault()
        e.stopPropagation()
        layout.selectBottomTab('terminal')
        return
      }

      // 专注模式（只在编辑区；主页上按了没反应，也别 preventDefault 吃掉输入）
      if (hit('focusMode')) {
        if (!layout.hasEntered) return
        e.preventDefault()
        e.stopPropagation()
        layout.switchFocusMode()
        return
      }

      // 锁屏（没设密码就什么都不做，免得锁上打不开）
      if (hit('lockScreen')) {
        const lock = useLockStore.getState()
        if (!lock.hasPassword) return
        e.preventDefault()
        e.stopPropagation()
        lock.lock()
      }

      /* findInDoc / saveDoc 不在这里处理：它们只在编辑区生效，
         由 CodeMirrorEditor（查找、保存）与 MarkdownFileEditor（保存）各自认键。 */
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
}
