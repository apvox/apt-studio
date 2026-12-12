/**
 * Sidebar — 左侧书稿面板，只显示当前选中的一页。
 *
 * 面板顶部不再放「目录 / 资料 / 知识库」页签：切左栏由活动栏统一控制，
 * 面板里再摆一排同样的名字就是两套开关控制同一件事——高亮可能不一致，
 * 280px 宽的栏还要先被导航占掉 30px。现在活动栏是唯一开关，
 * 面板顶上只留书名与「打开所在位置」。
 *
 * 目录与资料两页分别由 ManuscriptPane / MaterialsPane 渲染。
 *
 * 知识库页已移除：它只是搜索已入库文本的只读页，没有动作与反馈，新书里还是空的。
 * 助手写章前回忆前文仍用 `novel_search_knowledge`，索引继续在后台维护。
 */
import { FolderOpen } from 'lucide-react'
import { useProjectStore } from '../../stores/project-store'
import { useLayoutStore, type SidebarView } from '../../stores/layout-store'
import { host } from '../../services/ipc-client'
import ManuscriptPane from './sidebar/ManuscriptPane'
import MaterialsPane from './sidebar/MaterialsPane'
import StatsPane from './sidebar/StatsPane'
import { useShortcutStore } from '../../stores/shortcut-store'
import { formatKeys } from '../../shared/shortcut-map'

const VIEW_LABEL: Partial<Record<SidebarView, string>> = {
  manuscript: '目录',
  materials: '资料',
  stats: '写作统计',
}

export default function Sidebar() {
  const currentProject = useProjectStore(s => s.currentProject)
  const view = useLayoutStore(s => s.workspace.sidebar.view)
  const togglePanel = useLayoutStore(s => s.togglePanel)
  const sidebarKeys = useShortcutStore(s => s.bindings.toggleSidebar)

  return (
    <aside className="st-side">
      {/* 贴右缘的收起把手（原型 `.side-handle`）：鼠标靠近才浮出来。
          活动栏那个图标也能收，但那是"切页"那一排里的一个 —— 想收栏的人
          会先看栏的边缘，不会去 48px 外找图标。 */}
      <button className="st-side-handle" title={`收起左栏 (${formatKeys(sidebarKeys)})`} aria-label="收起左栏" onClick={() => togglePanel('sidebar')}>
        <svg width="7" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M15 5l-7 7 7 7" />
        </svg>
      </button>
      <div className="st-side-head">
        <div className="st-side-book">
          <span className="st-side-view" aria-hidden="true">{VIEW_LABEL[view] ?? '目录'}</span>
          <span className="st-side-name" title={currentProject?.name || ''}>
            {currentProject?.name || '未打开小说'}
          </span>
          {currentProject && (
            <button
              className="st-side-folder"
              title="打开书所在位置"
              aria-label="打开书所在位置"
              onClick={() => {
                void host.invoke('project:reveal', currentProject.path).then((res) => {
                  if (!res?.success) console.warn('打开所在位置失败：' + (res?.error ?? '未知原因'))
                })
              }}
            >
              <FolderOpen size={13} strokeWidth={1.6} />
            </button>
          )}
        </div>
      </div>

      <div className="st-side-body">
        {view === 'materials' && <MaterialsPane />}
        {view === 'stats' && <StatsPane />}
        {view !== 'materials' && view !== 'stats' && <ManuscriptPane />}
      </div>
    </aside>
  )
}

// 章节标题缓存：EditorArea 保存后清缓存要用（从老位置继续导出，避免调用方改动）
export { chapterTitleCache, clearChapterTitleCache } from '../../services/chapter-title-cache'
