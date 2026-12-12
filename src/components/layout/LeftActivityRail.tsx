/**
 * LeftActivityRail — 左侧 46px 活动栏。
 *
 * 阅读顺序是「书稿 → 正文 → 助手」：左栏翻资料，右栏叫 AI。图标若放在最右边，
 * 点目录要横跨整个窗口；AI 面板若贴在左边，写正文时又会先碰到 AI 再找目录。
 *
 * 规则：
 *   · 同一时刻只有一个高亮，点亮的再点一次收起。
 *   · 这排只管左栏显示哪一页：资料、目录、写作统计；资料在前，目录在后。
 *     统计曾开成编辑区页签，点一下正文就没了。
 *   · 助手不在这排：右栏收起后由窗边竖书签（RightPanelHandle）打开，避免两个入口。
 *   · 底部任务/命令是底部面板的两个页签，与上面一组用分隔线隔开。
 */
import {
  List, FolderOpen, TerminalSquare, BarChart2,
} from 'lucide-react'
import { useLayoutStore, type SidebarView } from '../../stores/layout-store'
import { useShortcutStore } from '../../stores/shortcut-store'
import { formatKeys } from '../../shared/shortcut-map'

export default function LeftActivityRail() {
  const sidebarOpen = useLayoutStore(s => s.workspace.sidebar.open)
  const sidebarView = useLayoutStore(s => s.workspace.sidebar.view)
  const selectSidebarView = useLayoutStore(s => s.selectSidebarView)
  const bottomTab = useLayoutStore(s => s.workspace.bottom.tab)
  const bottomPanelOpen = useLayoutStore(s => s.workspace.bottom.open)
  const selectBottomTab = useLayoutStore(s => s.selectBottomTab)
  const terminalKeys = useShortcutStore(s => s.bindings.toggleTerminal)

  const sideActive = (v: SidebarView) => sidebarOpen && sidebarView === v

  const railBtn = (opts: {
    key: string
    icon: React.ReactNode
    label: string
    on: boolean
    onClick: () => void
  }) => (
    <button
      key={opts.key}
      className={`st-rail-btn${opts.on ? ' is-on' : ''}`}
      title={opts.label}
      aria-label={opts.label}
      aria-pressed={opts.on}
      onClick={opts.onClick}
    >
      {opts.icon}
    </button>
  )

  return (
    <nav className="st-rail no-select" aria-label="工作区">
      {railBtn({
        key: 'materials',
        icon: <FolderOpen size={17} strokeWidth={sideActive('materials') ? 2 : 1.6} />,
        label: sideActive('materials') ? '收起资料' : '资料（世界观 / 人物 / 卷纲 / 写作）',
        on: sideActive('materials'),
        onClick: () => selectSidebarView('materials'),
      })}
      {railBtn({
        key: 'manuscript',
        /* 目录 = 卷 / 章节的清单。试过 ListTree（分支线在 17px 里糊成一团）、
     ListOrdered（序号像排行榜，不像"书的目录"），现在是 List：
     三条书目线 + 项目符，只表达"一份清单"，和旁边实心线条图标同一重量。 */
  icon: <List size={17} strokeWidth={sideActive('manuscript') ? 2 : 1.6} />,
        label: sideActive('manuscript') ? '收起目录' : '目录（卷 / 章节）',
        on: sideActive('manuscript'),
        onClick: () => selectSidebarView('manuscript'),
      })}
      {railBtn({
        key: 'stats',
        icon: <BarChart2 size={17} strokeWidth={sideActive('stats') ? 2 : 1.6} />,
        label: sideActive('stats') ? '收起写作统计' : '写作统计（今日 / 连续 / 卷分布）',
        on: sideActive('stats'),
        onClick: () => selectSidebarView('stats'),
      })}

      <div className="st-rail-gap" />

      <div className="st-rail-sep" />

      {/* 「任务」那颗已经删了：任务进度全在助手对话里，底部再开一个进度视图没人用。 */}
      {railBtn({
        key: 'terminal',
        icon: <TerminalSquare size={16} strokeWidth={bottomPanelOpen && bottomTab === 'terminal' ? 2 : 1.6} />,
        label: `命令（终端） ${formatKeys(terminalKeys)}`,
        on: bottomPanelOpen && bottomTab === 'terminal',
        onClick: () => selectBottomTab('terminal'),
      })}
    </nav>
  )
}
