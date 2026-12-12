import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import {
  Bookmark, BookOpen, ChevronLeft, ChevronRight, Compass, FileText, Globe, History, Layers,
  ListChecks, MessageSquare, MoreHorizontal, PenTool, Save, Settings, Users, X,
} from 'lucide-react'
import type { EditorView } from '@uiw/react-codemirror'
import { ContextMenu, type MenuEntry } from '../ui/ContextMenu'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '../ui/Dialog'
import { Button } from '../ui/Button'
import QuickPunctBar from '../editor/QuickPunctBar'
import ProjectDocEditor from '../editor/ProjectDocEditor'
import ChapterFileEditor from '../editor/ChapterFileEditor'
import { preloadChapter, preloadProjectDoc } from '../editor/doc-preload'
import MarkdownFileEditor from './MarkdownFileEditor'
import { clearChapterTitleCache } from './Sidebar'
import { useProjectStore } from '../../stores/project-store'
import { useEditorStore, type EditorTab } from '../../stores/editor-store'
import { useManuscriptStore } from '../../stores/manuscript-store'
import { useLayoutStore } from '../../stores/layout-store'
import { useEditorStatusStore } from '../../stores/editor-status-store'
import { useLLMStore } from '../../stores/llm-store'
import { useAgentStore } from '../../stores/agent-store'
import { host } from '../../services/ipc-client'
import { bookDocByFilePath, LEGACY_DOC_TYPES, type BookDocName } from '../../shared/book-docs'
import { shortcutLabel } from '../../shared/platform'
import type { EditorSurface, BubbleActions } from '../editor/editor-surface'
import '../editor/novel-editor.css'

/** CodeMirror 是个大包，只在真的打开章节时才加载 */
const CodeMirrorEditor = lazy(() => import('../editor/CodeMirrorEditor'))

const CHAPTER_DIR = '/章节内容/'

/**
 * 保存一个文件型 tab。
 *
 * `fs:write-file` 失败时是**返回 { success:false }、不抛错**，所以 `.catch()` 接不住；
 * 必须看返回值。只有真写成功才清 dirty —— 否则界面显示「已保存」而磁盘是空的，
 * 用户关掉窗口就等于丢稿，而且全程没有任何提示。
 */
async function saveTabFile(tabId: string, filePath: string | undefined, text: string): Promise<boolean> {
  if (!filePath) return false
  try {
    const result = await host.invoke('fs:write-file', filePath, text)
    if (!result?.success) {
      console.error('[EditorArea] 保存失败，未清 dirty 标记：', result?.error ?? '未知原因', filePath)
      return false
    }
  } catch (error) {
    console.error('[EditorArea] 保存抛异常，未清 dirty 标记：', error)
    return false
  }
  const store = useEditorStore.getState()
  store.clearDirty(tabId)
  store.syncContent(tabId, text)
  clearChapterTitleCache(filePath)
  return true
}

// ── 草稿编辑器（章节终稿文件） ──────────────────────────────

function ProseEditorWrapper({ tab, surface }: { tab: EditorTab; surface: EditorSurface }) {
  const [wordCount, setWordCount] = useState(0)
  const [saving, setSaving] = useState(false)
  const latest = useRef(tab.content ?? '')
  const viewRef = useRef<EditorView | null>(null)

  const insertPunct = useCallback((text: string, cursorOffset?: number) => {
    const view = viewRef.current
    if (!view) return
    view.focus()
    view.dispatch(view.state.replaceSelection(text))
    if (cursorOffset) {
      const head = view.state.selection.main.head + cursorOffset
      view.dispatch({ selection: { anchor: head, head } })
    }
  }, [])

  const save = async (text: string) => {
    setSaving(true)
    try {
      await saveTabFile(tab.id, tab.filePath, text)
    } finally {
      setSaving(false)
    }
  }

  // 正文同样走 800ms 自动保存。此前只有手动保存按钮：打字后切 Tab，
  // 组件卸载，最后一批字既不落盘也不在 dirty 里留痕（切回来还是旧稿）。
  useEffect(() => {
    if (!tab.dirty) return
    const timer = setTimeout(() => {
      void saveTabFile(tab.id, tab.filePath, latest.current)
    }, 800)
    return () => clearTimeout(timer)
  }, [tab.content, tab.dirty, tab.filePath, tab.id])

  // 卸载补写：切 Tab / 切书时把没落盘的写出去；失败仍保留 dirty，关窗握手会再试一次。
  useEffect(() => {
    return () => {
      const current = useEditorStore.getState().tabs.find(t => t.id === tab.id)
      if (current?.dirty && current.filePath) {
        void saveTabFile(tab.id, current.filePath, current.content ?? latest.current)
      }
    }
  }, [tab.id])

  // 编辑器入参集中在这里组装：JSX 只留挂载点，回调与文件路径的绑定不摊在标签上
  const editorProps = {
    mode: 'prose' as const,
    content: tab.content ?? '',
    filePath: tab.filePath,
    hideStatusBar: true,
    viewRef,
    surface,
    onCharCountChange: setWordCount,
    onChange: (text: string) => {
      latest.current = text
      useEditorStore.getState().editTabContent(tab.id, text)
    },
    onSave: save,
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex min-h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border)] bg-[var(--color-editor-bg)] px-3">
        <span className="ui-label truncate text-[var(--color-text-muted)]" title={tab.name}>
          {tab.name}
        </span>
        <div className="flex shrink-0 items-center gap-1 overflow-hidden">
          {wordCount > 0 && (
            <span className="ui-label shrink-0 whitespace-nowrap tabular-nums text-[var(--color-text-muted)]">
              {wordCount.toLocaleString()} 字
            </span>
          )}
          {tab.dirty && (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-warning)]" title="有未保存的修改" />
              <button
                type="button"
                className="icon-btn h-[22px] w-6"
                title={`保存（${shortcutLabel('S')}）`}
                disabled={saving}
                onClick={() => void save(latest.current)}
              >
                <Save size={13} strokeWidth={1.5} />
              </button>
            </>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-hidden">
        <Suspense
          fallback={
            <div className="ui-label flex h-full items-center justify-center text-[var(--color-text-muted)]">
              加载编辑器...
            </div>
          }
        >
          <CodeMirrorEditor key={tab.id} {...editorProps} />
        </Suspense>
      </div>

      <QuickPunctBar onInsert={insertPunct} visible />
    </div>
  )
}

// ── 空状态 ──────────────────────────────────────────────────

function EmptyStage({ lines }: { lines: string[] }) {
  return (
    <div
      id="wuqiao-editor-area"
      className="flex h-full w-full flex-col overflow-hidden bg-[var(--color-editor-bg)]"
    >
      <div className="flex flex-1 items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-center">
          <PenTool size={36} className="text-[var(--color-text-muted)] opacity-50" />
          <span className="ui-body text-[var(--color-text-secondary)]">{lines[0]}</span>
          {lines[1] && <span className="ui-label text-[var(--color-text-muted)]">{lines[1]}</span>}
        </div>
      </div>
    </div>
  )
}

// ── 页签 ────────────────────────────────────────────────────

/** 小说资料的图标按「是哪一份」选，不按页签类型选——所有资料现在共用一个页签类型 */
const DOC_ICONS: Record<BookDocName, typeof FileText> = {
  世界观: Globe,
  人物库: Users,
  素材库: FileText,
  创作罗盘: Compass,
  全书大纲: BookOpen,
  卷纲: Layers,
  细纲: ListChecks,
  章节摘要: FileText,
  伏笔: Bookmark,
  文风记忆: PenTool,
  角色语气档案: MessageSquare,
}

/**
 * 页签 → 它是不是一份小说资料。
 * 新页签自带 doc；历史页签只存了 type（world-building / character / …），靠旧表认回来，
 * 否则升级后旧标签页会变成空白。
 */
function bookDocOf(tab: EditorTab): BookDocName | undefined {
  return tab.doc ?? LEGACY_DOC_TYPES[tab.type]
}

function TabIcon({ tab }: { tab: EditorTab }) {
  const doc = bookDocOf(tab)
  if (doc) {
    const Icon = DOC_ICONS[doc] ?? FileText
    return <Icon size={14} />
  }
  switch (tab.type) {
    case 'config':
      return <Settings size={14} />
    case 'chapter-card':
      return <BookOpen size={14} />
    case 'version-history':
      return <History size={14} />
    default:
      return <FileText size={14} />
  }
}

/** 章名只在书稿快照里，页签显示时按章号反查 */
function useChapterTitle() {
  const chapters = useManuscriptStore(state => state.chapters)
  return useCallback(
    (tab: EditorTab) => {
      if (tab.type !== 'chapter' || !tab.filePath) return ''
      const chapterNumber = Number(tab.filePath.replace(/\\/g, '/').match(/\/第(\d+)章\.md$/)?.[1] ?? 0)
      if (!chapterNumber) return ''
      return chapters.find(chapter => chapter.n === chapterNumber)?.title ?? ''
    },
    [chapters]
  )
}

// ── 主区域 ──────────────────────────────────────────────────

export default function EditorArea() {
  const currentProject = useProjectStore(state => state.currentProject)
  const tabs = useEditorStore(state => state.tabs)
  const activeTabId = useEditorStore(state => state.activeTabId)
  const closeTabById = useEditorStore(state => state.closeTabById)
  const activateTab = useEditorStore(state => state.activateTab)
  const chapterTitle = useChapterTitle()

  // 编辑器面契约：订阅与 store 写点只收在本容器，下面的面组件只收 props 与回调
  const focusMode = useLayoutStore(state => state.focusMode)

  const onEdit = useCallback((tabId: string, text: string) => {
    useEditorStore.getState().editTabContent(tabId, text)
  }, [])
  const onSyncContent = useCallback((tabId: string, text: string) => {
    useEditorStore.getState().syncContent(tabId, text)
  }, [])
  const onWritten = useCallback((tabId: string) => {
    useEditorStore.getState().clearDirty(tabId)
  }, [])
  const onSavedChange = useCallback((state: 'saved' | 'editing' | 'error') => {
    useEditorStatusStore.getState().setSaved(state)
  }, [])
  const onResetCaret = useCallback(() => {
    useEditorStatusStore.getState().setCaret(0, 0)
  }, [])
  const onWordsChange = useCallback((n: number) => {
    useEditorStatusStore.getState().setWords(n)
  }, [])
  const onCaretChange = useCallback((line: number, col: number) => {
    useEditorStatusStore.getState().setCaret(line, col)
  }, [])

  const bubble = useMemo<BubbleActions>(() => ({
    complete: async (messages, handlers) => {
      await useLLMStore.getState().streamCompletion(messages, {
        onChunk: handlers.onChunk,
        onError: () => handlers.onError(),
      })
    },
    revealAgentPanel: () => {
      const layout = useLayoutStore.getState()
      if (!layout.workspace.right.open) layout.togglePanel('right')
      layout.selectRightView('agent')
    },
    submitToAgent: async (text: string) => {
      await useAgentStore.getState().submit(text)
    },
  }), [])

  const surface = useMemo<EditorSurface>(() => ({
    focusMode,
    onEdit,
    onSyncContent,
    onWritten,
    onSavedChange,
    onResetCaret,
    onWordsChange,
    onCaretChange,
    bubble,
  }), [focusMode, onEdit, onSyncContent, onWritten, onSavedChange, onResetCaret, onWordsChange, onCaretChange, bubble])

  const activeTab = tabs.find(tab => tab.id === activeTabId)

  // 没有活跃页签但有页签：兜底激活第一个，否则整块区域空白
  useEffect(() => {
    if (tabs.length > 0 && !activeTab) activateTab(tabs[0].id)
  }, [tabs, activeTab, activateTab])

  // 打开页签前预读文件，避免首帧空白
  const activeFile = activeTab?.filePath ?? ''
  useEffect(() => {
    if (!activeFile) return
    if (activeFile.includes(CHAPTER_DIR)) preloadChapter(activeFile)
    // 认文档用那张表，别在这里再抄一遍文件名——抄一遍就会漏掉新加的那些
    else if (bookDocByFilePath(activeFile)) preloadProjectDoc(activeFile)
  }, [activeFile])

  const tabBarRef = useRef<HTMLDivElement>(null)
  const activeTabRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [activeTabId])

  const switchTab = useCallback(
    (direction: 'left' | 'right') => {
      if (tabs.length === 0) return
      const current = tabs.findIndex(tab => tab.id === activeTabId)
      const step = direction === 'left' ? -1 : 1
      const next = (current + step + tabs.length) % tabs.length
      activateTab(tabs[next].id)
    },
    [tabs, activeTabId, activateTab]
  )

  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const toggleMoreMenu = useCallback(() => setMoreMenuOpen(prev => !prev), [])
  const [tabMenu, setTabMenu] = useState<{ tabId: string; position: { x: number; y: number } } | null>(null)
  const [closeConfirm, setCloseConfirm] = useState<string | null>(null)
  const [batchCloseConfirm, setBatchCloseConfirm] = useState<string[] | null>(null)

  const tryCloseTab = useCallback(
    (tabId: string) => {
      const tab = tabs.find(item => item.id === tabId)
      if (!tab || tab.pinned) return
      if (tab.dirty) setCloseConfirm(tabId)
      else closeTabById(tabId)
    },
    [tabs, closeTabById]
  )

  const tryBatchClose = useCallback(
    (tabIds: string[]) => {
      const closable = tabIds.filter(id => {
        const tab = tabs.find(item => item.id === id)
        return tab && !tab.pinned
      })
      if (closable.some(id => tabs.find(item => item.id === id)?.dirty)) setBatchCloseConfirm(closable)
      else closable.forEach(id => closeTabById(id))
    },
    [tabs, closeTabById]
  )

  /** 右键菜单与三点菜单共用同一套关闭项，区别只是作用在哪个页签上 */
  const closeMenuItems = useCallback(
    (tabId: string): MenuEntry[] => {
      const target = tabs.find(tab => tab.id === tabId)
      const index = tabs.findIndex(tab => tab.id === tabId)
      const others = tabs.filter(tab => tab.id !== tabId && !tab.pinned).map(tab => tab.id)
      const right = tabs.slice(index + 1).filter(tab => !tab.pinned).map(tab => tab.id)
      const all = tabs.filter(tab => !tab.pinned).map(tab => tab.id)

      return [
        { id: 'close', label: '关闭', hint: shortcutLabel('W'), disabled: target?.pinned, run: () => tryCloseTab(tabId) },
        {
          id: 'close-others',
          label: '关闭其他',
          disabled: tabs.length <= 1 || target?.pinned,
          run: () => tryBatchClose(others),
        },
        { id: 'close-right', label: '关闭右侧所有', disabled: right.length === 0, run: () => tryBatchClose(right) },
        { id: 'divider-1', rule: 'divider' },
        { id: 'close-all', label: '关闭所有', danger: true, disabled: all.length === 0, run: () => tryBatchClose(all) },
      ]
    },
    [tabs, tryCloseTab, tryBatchClose]
  )

  const moreMenuItems = useCallback((): MenuEntry[] => {
    if (!activeTabId) return closeMenuItems('')
    const gotoEntries = tabs.map(
      (tab): MenuEntry => ({
        id: `goto-${tab.id}`,
        label: tab.name,
        icon: tab.id === activeTabId ? <span className="font-bold text-[var(--color-accent)]">●</span> : undefined,
        run: () => activateTab(tab.id),
      })
    )
    if (gotoEntries.length === 0) return closeMenuItems(activeTabId)
    return [...closeMenuItems(activeTabId), { id: 'divider-2', rule: 'divider' }, ...gotoEntries]
  }, [tabs, activeTabId, closeMenuItems, activateTab])

  // ⌘W 关闭当前页签（有改动先问）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'w') return
      event.preventDefault()
      const state = useEditorStore.getState()
      const tab = state.tabs.find(item => item.id === state.activeTabId)
      if (!tab || tab.pinned) return
      if (tab.dirty) setCloseConfirm(tab.id)
      else state.closeTabById(tab.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  if (!currentProject) return <EmptyStage lines={['还没有打开小说', '在左侧书架新建或打开一本']} />
  if (tabs.length === 0) return <EmptyStage lines={['在左侧目录里点一章开始写']} />

  return (
    <div id="wuqiao-editor-area" className="st-editor">
      <div className="st-tabbar no-select">
        <div className="st-tabbar-scroll" ref={tabBarRef}>
          {tabs.map(tab => {
            const on = activeTabId === tab.id
            const title = chapterTitle(tab)
            return (
              <div
                key={tab.id}
                ref={on ? activeTabRef : undefined}
                role="tab"
                aria-selected={on}
                className={`st-etab${on ? ' is-on' : ''}`}
                title={title ? `${tab.name} ${title}` : tab.name}
                onClick={() => activateTab(tab.id)}
                onContextMenu={event => {
                  event.preventDefault()
                  activateTab(tab.id)
                  setTabMenu({ tabId: tab.id, position: { x: event.clientX, y: event.clientY } })
                }}
              >
                <span className="st-etab-icon">
                  <TabIcon tab={tab} />
                </span>
                <span className="st-etab-name" style={{ maxWidth: 'calc(180px * var(--ui-scale, 1))' }}>
                  {tab.name}
                  {title && <em className="st-etab-title">{title}</em>}
                </span>
                {/* 有改动时默认显示圆点，hover 变叉：点一下仍然会弹确认，不会静默丢稿 */}
                <TabCloseButton
                  dirty={tab.dirty}
                  onRequestClose={event => {
                    event.stopPropagation()
                    tryCloseTab(tab.id)
                  }}
                />
              </div>
            )
          })}
        </div>

        <div className="st-tabbar-actions">
          <button type="button" className="icon-btn" onClick={() => switchTab('left')} title="上一个编辑器">
            <ChevronLeft size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={() => switchTab('right')} title="下一个编辑器">
            <ChevronRight size={14} />
          </button>
          <MoreMenuButton buttonRef={moreButtonRef} onToggle={toggleMoreMenu} />
        </div>
      </div>

      <div className="st-canvas">
        <CanvasContent tab={activeTab} surface={surface} projectPath={currentProject?.path ?? ''} />
      </div>

      {tabMenu && (
        <ContextMenu
          entries={closeMenuItems(tabMenu.tabId)}
          position={tabMenu.position}
          onClose={() => setTabMenu(null)}
        />
      )}

      {moreMenuOpen && moreButtonRef.current && (
        <ContextMenu
          entries={moreMenuItems()}
          position={{ x: moreButtonRef.current.getBoundingClientRect().right - 200, y: moreButtonRef.current.getBoundingClientRect().bottom + 4 }}
          onClose={() => setMoreMenuOpen(false)}
        />
      )}

      <ConfirmDialog
        open={closeConfirm !== null}
        title="关闭未保存的文件"
        description={`「${tabs.find(tab => tab.id === closeConfirm)?.name ?? '该文件'}」有未保存的修改。是否放弃修改并关闭？`}
        confirmLabel="放弃修改"
        onCancel={() => setCloseConfirm(null)}
        onConfirm={() => {
          if (closeConfirm) closeTabById(closeConfirm)
          setCloseConfirm(null)
        }}
      />

      <ConfirmDialog
        open={batchCloseConfirm !== null}
        wide
        title="关闭多个文件"
        description={batchCloseMessage(batchCloseConfirm ?? [], tabs)}
        confirmLabel="放弃修改并关闭"
        onCancel={() => setBatchCloseConfirm(null)}
        onConfirm={() => {
          batchCloseConfirm?.forEach(id => closeTabById(id))
          setBatchCloseConfirm(null)
        }}
      />
    </div>
  )
}

function batchCloseMessage(ids: string[], tabs: EditorTab[]): string {
  const dirty = ids.filter(id => tabs.find(tab => tab.id === id)?.dirty).length
  return dirty > 0
    ? `即将关闭 ${ids.length} 个文件，其中 ${dirty} 个有未保存的修改。是否放弃修改并全部关闭？`
    : `即将关闭 ${ids.length} 个文件。`
}

/** 关闭类确认弹窗：标题、说明与动作按钮共用一套骨架，两个确认框只传文案与回调 */
function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  wide,
  onCancel,
  onConfirm,
}: {
  open: boolean
  title: string
  description: string
  confirmLabel: string
  wide?: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={value => !value && onCancel()}>
      <DialogContent className={wide ? 'max-w-[400px]' : 'max-w-[380px]'}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <ConfirmActions confirmLabel={confirmLabel} onCancel={onCancel} onConfirm={onConfirm} />
      </DialogContent>
    </Dialog>
  )
}

/** 弹窗底部动作：取消走次色幽灵钮，破坏性确认走错误色实心钮 */
function ConfirmActions({
  confirmLabel,
  onCancel,
  onConfirm,
}: {
  confirmLabel: string
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <DialogFooter className="gap-2">
      <Button variant="ghost" onClick={onCancel}>取消</Button>
      <Button variant="destructive" onClick={onConfirm}>{confirmLabel}</Button>
    </DialogFooter>
  )
}

/** 页签关闭钮：脏态下默认显示圆点、hover 变叉；点击行为交给父级处理 */
function TabCloseButton({
  dirty,
  onRequestClose,
}: {
  dirty?: boolean
  onRequestClose: (event: ReactMouseEvent<HTMLButtonElement>) => void
}) {
  return (
    <button
      type="button"
      className="st-etab-close group/close"
      title={dirty ? '有未保存的修改，点击关闭' : `关闭（${shortcutLabel('W')}）`}
      onClick={onRequestClose}
    >
      {dirty ? (
        <>
          <span className="st-etab-dot group-hover/close:hidden" />
          <X size={11} className="hidden group-hover/close:block" />
        </>
      ) : (
        <X size={11} />
      )}
    </button>
  )
}

/** 页签列表入口：按钮只把 ref 交回父级定位菜单，开合状态由父级持有 */
function MoreMenuButton({
  buttonRef,
  onToggle,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>
  onToggle: () => void
}) {
  return (
    <button ref={buttonRef} type="button" className="icon-btn" title="已打开的编辑器" onClick={onToggle}>
      <MoreHorizontal size={14} />
    </button>
  )
}

/** 按页签类型选渲染器；没有匹配的类型就不渲染（旧类型已随旧引擎清理） */
function CanvasContent({ tab, surface, projectPath }: { tab: EditorTab | undefined; surface: EditorSurface; projectPath: string }): ReactNode {
  if (!tab) return null
  const filePath = tab.filePath ?? ''

  if (tab.type === 'chapter') {
    if (filePath.includes(CHAPTER_DIR)) return <ChapterFileEditor key={tab.id} tab={tab} surface={surface} />
    if (!filePath.startsWith('wuqiao://draft/')) return <ProseEditorWrapper key={tab.id} tab={tab} surface={surface} />
    return null
  }

  /* 小说资料（世界观 / 人物库 / 素材库 / 创作罗盘 / 全书大纲 / 卷纲 / 细纲 /
     章节摘要 / 伏笔 / 文风记忆 / 角色语气档案）共用这一个渲染器。
     以前是五个 case 各写一遍，加一份资料要在四个文件里各改一处。 */
  const doc = bookDocOf(tab)
  if (doc) {
    return (
      <ProjectDocEditor
        key={tab.id}
        doc={doc}
        tabId={tab.id}
        projectPath={projectPath}
        surface={surface}
      />
    )
  }

  switch (tab.type) {
    // 只读内容（助手工具打开的报告等）：版式与正文对齐，字号跟随 --ui-editor-scale
    case 'arch-file':
      return (
        <div className="h-full overflow-auto whitespace-pre-wrap text-[var(--color-text)]">
          <div className="editor-text mx-auto" style={{ maxWidth: 800, padding: '40px 40px 100px' }}>
            {tab.content || ''}
          </div>
        </div>
      )
    case 'md-file':
      return (
        <MarkdownFileEditor
          key={tab.id}
          filePath={filePath}
          tabId={tab.id}
          title={filePath || tab.name}
          surface={surface}
        />
      )
    default:
      return null
  }
}
