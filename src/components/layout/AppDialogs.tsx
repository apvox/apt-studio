/**
 * AppDialogs — 最外层懒加载弹窗组。
 *
 * 弹窗不受 hasEntered 限制，统一放在最外层：首启不加载代码，打开瞬间才拉
 * （React.lazy + Suspense，fallback null，打开瞬间无感知）。
 */
import { Suspense, lazy } from 'react'

const NewProjectDialog = lazy(() => import('../dialogs/NewProjectDialog'))
const ImportNovelDialog = lazy(() => import('../dialogs/ImportNovelDialog'))
const ExportDialog = lazy(() => import('../dialogs/ExportDialog'))
const SettingsModal = lazy(() => import('../settings/SettingsModal'))
// 首启向导：没配模型时自己弹（自己判断条件，不需要父组件给 open）
const FirstRunDialog = lazy(() => import('../dialogs/FirstRunDialog'))

interface AppDialogsProps {
  settingsOpen: boolean
  newProjectOpen: boolean
  exportOpen: boolean
  importNovelOpen: boolean
  onCloseSettings: () => void
  onCloseNewProject: () => void
  onCloseExport: () => void
  onCloseImportNovel: () => void
}

export default function AppDialogs({
  settingsOpen,
  newProjectOpen,
  exportOpen,
  importNovelOpen,
  onCloseSettings,
  onCloseNewProject,
  onCloseExport,
  onCloseImportNovel,
}: AppDialogsProps) {
  return (
    <Suspense fallback={null}>
      <NewProjectDialog open={newProjectOpen} onClose={onCloseNewProject} />
      <ImportNovelDialog open={importNovelOpen} onClose={onCloseImportNovel} />
      <ExportDialog isOpen={exportOpen} onClose={onCloseExport} />
      <SettingsModal open={settingsOpen} onClose={onCloseSettings} />
      <FirstRunDialog />
    </Suspense>
  )
}
