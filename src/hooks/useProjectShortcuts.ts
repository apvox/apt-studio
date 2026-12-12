/**
 * useProjectShortcuts — 项目级全局快捷键：Cmd/Ctrl+N 新建项目，Cmd/Ctrl+O 打开项目。
 *
 * 注意：Cmd+=/- 缩放归 TitleBar；左栏 / 助手 / 专注 / 锁屏归
 * useGlobalShortcuts（捕获阶段，知道"没设密码就不锁"，键位可在设置里改），这里不重复注册。
 */
import { useEffect } from 'react'

import { useLayoutStore } from '../stores/layout-store'
import { useProjectStore } from '../stores/project-store'
import { useLockStore } from '../stores/lock-store'
import { host } from '../services/ipc-client'

export function useProjectShortcuts(): void {
  useEffect(() => {
    const handleKeyDown = async (e: KeyboardEvent) => {
      if (useLockStore.getState().isLocked) return
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault()
        useLayoutStore.getState().openDialog('newProject')
      } else if (e.key === 'o' || e.key === 'O') {
        e.preventDefault()
        const folder = await host.invoke('dialog:select-folder')
        if (folder) {
          useProjectStore.getState().enterProject(folder)
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])
}
