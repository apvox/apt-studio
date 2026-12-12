import { create } from 'zustand'
import type { BookDocName } from '../shared/book-docs'

export interface EditorTab {
  id: string
  name: string
  type:
    | 'chapter' | 'volume-plan' | 'outline' | 'synopsis' | 'character' | 'world-building'
    | 'book-doc'
    | 'config' | 'config-section' | 'chapter-card' | 'bp-chapter' | 'arch-file' | 'md-file'
    | 'version-history'
  filePath?: string
  content?: string
  /** 有未保存修改 */
  dirty?: boolean
  /** 固定页签，不能关 */
  pinned?: boolean
  /** config-section 的分区名 */
  section?: string
  /** book-doc：是哪一份小说资料（名字会改，文件是准的） */
  doc?: BookDocName
}

interface EditorStoreState {
  tabs: EditorTab[]
  activeTabId: string | null

  /** 已打开则激活（顺带更新标题与跳转指令），否则追加 */
  openTab: (tab: EditorTab) => void
  closeTabById: (tabId: string) => void
  /** 激活项必须在集合内；不在集合里的 id 不生效 */
  activateTab: (tabId: string) => void
  /** 用户改字：换内容并标脏 */
  editTabContent: (tabId: string, content: string) => void
  /** 非用户来源（AI 生成完、重新读盘）：只换内容，不动 dirty */
  syncContent: (tabId: string, content: string) => void
  markDirty: (tabId: string) => void
  clearDirty: (tabId: string) => void
  closeAllTabs: () => void
}

/** 同一页签的判定：id 相同，或同类型同路径 */
function sameTab(a: EditorTab, b: EditorTab): boolean {
  return a.id === b.id || (b.filePath !== undefined && a.filePath === b.filePath && a.type === b.type)
}

/** 关闭索引 index 后接替激活的相邻页签：先右邻，没有再左邻 */
function pickNextActive(tabs: EditorTab[], index: number): EditorTab | null {
  return tabs[index] ?? tabs[index - 1] ?? null
}

export const useEditorStore = create<EditorStoreState>()(set => {
  /** 所有"改一个页签"的操作都走这里，避免三份 map 各写一遍 */
  const patchTab = (tabId: string, change: Partial<EditorTab>) =>
    set(state => ({ tabs: state.tabs.map(tab => (tab.id === tabId ? { ...tab, ...change } : tab)) }))

  return {
    tabs: [],
    activeTabId: null,

    openTab: tab =>
      set(state => {
        const existing = state.tabs.find(item => sameTab(item, tab))
        if (!existing) return { tabs: [...state.tabs, tab], activeTabId: tab.id }
        // 已打开：除了标题，只同步文档类型；内容由编辑器自己读写。
        return {
          tabs: state.tabs.map(item =>
            item.id === existing.id
              ? {
                  ...item,
                  name: tab.name,
                  doc: tab.doc ?? item.doc,
                }
              : item
          ),
          activeTabId: existing.id,
        }
      }),

    closeTabById: tabId =>
      set(state => {
        const index = state.tabs.findIndex(tab => tab.id === tabId)
        if (index < 0 || state.tabs[index].pinned) return state
        const tabs = state.tabs.filter(tab => tab.id !== tabId)
        if (state.activeTabId !== tabId) return { tabs }
        const next = pickNextActive(tabs, index)
        return { tabs, activeTabId: next?.id ?? null }
      }),

    activateTab: tabId =>
      set(state => (state.tabs.some(tab => tab.id === tabId) ? { activeTabId: tabId } : state)),

    editTabContent: (tabId, content) =>
      set(state => ({
        tabs: state.tabs.map(tab => (tab.id === tabId ? { ...tab, content, dirty: true } : tab)),
      })),

    syncContent: (tabId, content) => patchTab(tabId, { content }),

    markDirty: tabId => patchTab(tabId, { dirty: true }),

    clearDirty: tabId => patchTab(tabId, { dirty: false }),

    closeAllTabs: () => set({ tabs: [], activeTabId: null }),
  }
})
