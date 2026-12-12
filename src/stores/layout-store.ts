import { create } from 'zustand'

/** 左栏视图。'project' / 'config' / 'architecture' / 'blueprints' / 'reference' / 'knowledge' 是旧存档名 */
export type SidebarView =
  | 'home' | 'workflow' | 'manuscript' | 'materials' | 'characters' | 'stats' | 'settings'
  | 'project' | 'config' | 'architecture' | 'blueprints' | 'reference' | 'knowledge'

export type BottomTab = 'terminal'

/** 右栏只有一个视图：助手对话。原来的 'ai-output'（体检列表）已删，明细搬去资料页 */
export type RightView = 'agent'

/** 左栏最小宽度：再窄下去「世界观 1,244 字」这类行在 1.5 倍字号时会截断 */
export const SIDEBAR_BASE_MIN = 240
export const SIDEBAR_BASE_MAX = 500
/** 右侧面板最小宽度：只保输入框那一行（+ / 权限 / 模型 / 发送）不换行。
 * 原来定 400 是为了"正文一行 24 个汉字"，但真实使用里 1152 宽的窗口
 * 扣掉左栏 280 + 活动栏 46 + 编辑区最小 480 之后只剩 346 —— 右栏要 400，
 * 只能从编辑区里抢，正文就被挤窄了。降到 340：一行 18 字左右，能看能写；
 * 想宽自己拖，别再让最小值把稿纸顶掉。 */
export const AI_PANEL_BASE_MIN = 340
export const AI_PANEL_BASE_MAX = 780

/** 持久化 key 不改：改了老用户下次启动就丢侧栏与右栏宽度 */
const WIDTH_KEY = 'wuqiao.layout.widths'

const SIDEBAR_DEFAULT_WIDTH = 280
const RIGHT_DEFAULT_WIDTH = 420
const BOTTOM_DEFAULT_HEIGHT = 200
const BOTTOM_HEIGHT_MIN = 100
const BOTTOM_HEIGHT_MAX = 500

/** 旧视图名统一落到现有页面，别让存档打开后是一片空 */
function mapLegacyView(view: SidebarView): SidebarView {
  switch (view) {
    case 'config':
    case 'architecture':
    case 'blueprints':
      return 'workflow'
    case 'project':
      return 'manuscript'
    case 'reference':
      return 'materials'
    case 'knowledge':
      // 知识库整页已删，索引只在后台给助手用
      return 'manuscript'
    default:
      return view
  }
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/** 持久化对象的字段名沿用旧版（sidebarWidth / aiPanelWidth），只换内存里的归属对象 */
interface PersistedWidths {
  sidebarWidth: number
  aiPanelWidth: number
}

/** 存的是 scale=1 的基准 px；宽度不跟缩放走，所以渲染时原样使用 */
function loadPersistedWidths(): PersistedWidths {
  try {
    const raw = localStorage.getItem(WIDTH_KEY)
    if (!raw) return { sidebarWidth: SIDEBAR_DEFAULT_WIDTH, aiPanelWidth: RIGHT_DEFAULT_WIDTH }
    const saved = JSON.parse(raw) as Partial<PersistedWidths>
    return {
      sidebarWidth: clamp(Number(saved.sidebarWidth) || SIDEBAR_DEFAULT_WIDTH, SIDEBAR_BASE_MIN, SIDEBAR_BASE_MAX),
      aiPanelWidth: clamp(Number(saved.aiPanelWidth) || RIGHT_DEFAULT_WIDTH, AI_PANEL_BASE_MIN, AI_PANEL_BASE_MAX),
    }
  } catch {
    return { sidebarWidth: SIDEBAR_DEFAULT_WIDTH, aiPanelWidth: RIGHT_DEFAULT_WIDTH }
  }
}

function persistWidths(widths: PersistedWidths): void {
  try {
    localStorage.setItem(WIDTH_KEY, JSON.stringify(widths))
  } catch {
    // 隐私模式下写不进去，下次回默认宽度而已
  }
}

interface SidebarPanel {
  open: boolean
  view: SidebarView
  width: number
}

interface RightPanel {
  open: boolean
  view: RightView
  width: number
}

interface BottomPanel {
  open: boolean
  tab: BottomTab
  height: number
}

/** 三个面板的开合、视图、尺寸收在同一个布局对象里，不再是一堆平铺数字 */
interface WorkspaceLayout {
  sidebar: SidebarPanel
  right: RightPanel
  bottom: BottomPanel
}

type DialogName = 'settings' | 'newProject' | 'export' | 'importNovel'
type DialogState = Record<DialogName, boolean>

type PanelName = 'sidebar' | 'right' | 'bottom'

interface LayoutActions {
  setEntered: (entered: boolean) => void
  togglePanel: (panel: PanelName) => void
  selectSidebarView: (view: SidebarView) => void
  openSidebarView: (view: SidebarView) => void
  resizeSidebar: (width: number) => void
  setRightPanelOpen: (open: boolean) => void
  resizeRightPanel: (width: number) => void
  selectRightView: (view: RightView) => void
  showRightPanel: (view: RightView) => void
  selectBottomTab: (tab: BottomTab) => void
  resizeBottomPanel: (height: number) => void
  showBottomTab: (tab: BottomTab) => void
  openDialog: (name: DialogName) => void
  closeDialog: (name: DialogName) => void
  switchFocusMode: () => void
  resetLayout: () => void
}

interface LayoutState extends LayoutActions {
  workspace: WorkspaceLayout
  dialogs: DialogState
  hasEntered: boolean
  focusMode: boolean
}

const persisted = loadPersistedWidths()

const initialWorkspace: WorkspaceLayout = {
  sidebar: { open: true, view: 'materials', width: persisted.sidebarWidth },
  right: { open: true, view: 'agent', width: persisted.aiPanelWidth },
  /* 高度只在内存里，不写 localStorage —— 重启回到默认，不沿用上次 */
  bottom: { open: false, tab: 'terminal', height: BOTTOM_DEFAULT_HEIGHT },
}

export const useLayoutStore = create<LayoutState>()(set => {
  /** 宽度改动落一次盘；视图、开合这些不持久化的字段不走这里 */
  const persistWorkspaceWidths = (workspace: WorkspaceLayout): void => {
    persistWidths({ sidebarWidth: workspace.sidebar.width, aiPanelWidth: workspace.right.width })
  }

  return {
    workspace: initialWorkspace,
    dialogs: { settings: false, newProject: false, export: false, importNovel: false },
    hasEntered: false,
    /* 冷启动停在「资料」：作者开书第一件事多半是翻世界观/人物/卷纲，不是看章列表。
       这个值只在内存里，不写 localStorage —— 重启要回到默认，而不是回到上次那页。 */
    focusMode: false,

    // 回主页时把专注模式关掉：主页没有左右栏，带着它进去只会看到一片空白
    setEntered: entered =>
      set(entered ? { hasEntered: true } : { hasEntered: false, focusMode: false }),

    togglePanel: panel => set(state => {
      const workspace = state.workspace
      if (panel === 'sidebar') {
        return { workspace: { ...workspace, sidebar: { ...workspace.sidebar, open: !workspace.sidebar.open } } }
      }
      if (panel === 'right') {
        return { workspace: { ...workspace, right: { ...workspace.right, open: !workspace.right.open } } }
      }
      return { workspace: { ...workspace, bottom: { ...workspace.bottom, open: !workspace.bottom.open } } }
    }),

    // 点页签：已是当前页就折叠，否则切过去并展开
    selectSidebarView: view => set(state => {
      const mapped = mapLegacyView(view)
      const sidebar = state.workspace.sidebar
      return {
        workspace: {
          ...state.workspace,
          sidebar: { ...sidebar, view: mapped, open: sidebar.view === mapped ? !sidebar.open : true },
        },
      }
    }),

    // 切页并强制展开（供"去某页"这类跳转用）
    openSidebarView: view => set(state => ({
      workspace: {
        ...state.workspace,
        sidebar: { ...state.workspace.sidebar, view: mapLegacyView(view), open: true },
      },
    })),

    resizeSidebar: width => set(state => {
      const sidebar = { ...state.workspace.sidebar, width: clamp(width, SIDEBAR_BASE_MIN, SIDEBAR_BASE_MAX) }
      const workspace = { ...state.workspace, sidebar }
      persistWorkspaceWidths(workspace)
      return { workspace }
    }),

    setRightPanelOpen: open => set(state => ({
      workspace: { ...state.workspace, right: { ...state.workspace.right, open } },
    })),

    resizeRightPanel: width => set(state => {
      const right = { ...state.workspace.right, width: clamp(width, AI_PANEL_BASE_MIN, AI_PANEL_BASE_MAX) }
      const workspace = { ...state.workspace, right }
      persistWorkspaceWidths(workspace)
      return { workspace }
    }),

    selectRightView: view => set(state => ({
      workspace: { ...state.workspace, right: { ...state.workspace.right, view } },
    })),

    showRightPanel: view => set(state => ({
      workspace: { ...state.workspace, right: { ...state.workspace.right, open: true, view } },
    })),

    selectBottomTab: tab => set(state => {
      const bottom = state.workspace.bottom
      return {
        workspace: { ...state.workspace, bottom: { ...bottom, tab, open: bottom.tab === tab ? !bottom.open : true } },
      }
    }),

    resizeBottomPanel: height => set(state => ({
      workspace: {
        ...state.workspace,
        bottom: { ...state.workspace.bottom, height: clamp(height, BOTTOM_HEIGHT_MIN, BOTTOM_HEIGHT_MAX) },
      },
    })),

    showBottomTab: tab => set(state => ({
      workspace: { ...state.workspace, bottom: { ...state.workspace.bottom, open: true, tab } },
    })),

    openDialog: name => set(state => ({ dialogs: { ...state.dialogs, [name]: true } })),
    closeDialog: name => set(state => ({ dialogs: { ...state.dialogs, [name]: false } })),

    // 专注模式只在编辑区有意义：在主页切它只会让下次进入是一片空白
    switchFocusMode: () => set(state => (state.hasEntered ? { focusMode: !state.focusMode } : {})),

    resetLayout: () => set(state => {
      const workspace: WorkspaceLayout = {
        sidebar: { ...state.workspace.sidebar, width: SIDEBAR_DEFAULT_WIDTH },
        right: { ...state.workspace.right, width: RIGHT_DEFAULT_WIDTH },
        bottom: { ...state.workspace.bottom, height: BOTTOM_DEFAULT_HEIGHT },
      }
      persistWorkspaceWidths(workspace)
      return { workspace }
    }),
  }
})
