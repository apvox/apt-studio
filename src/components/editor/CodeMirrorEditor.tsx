import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import CodeMirror, { EditorView, type ReactCodeMirrorRef, type ViewUpdate } from '@uiw/react-codemirror'
import { EditorState } from '@codemirror/state'
import { keymap, type KeyBinding } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { closeSearchPanel, openSearchPanel, search } from '@codemirror/search'
import EditorBubbleMenu, { type SelectionRange } from './EditorBubbleMenu'
import { EDITOR_SHELL_OPTIONS, type ShellOptionKey } from './editor-shell-options'
import type { EditorSurface } from './editor-surface'
import { afterTwoFrames, traceMark } from '../../services/startup-trace'
import { useShortcutStore } from '../../stores/shortcut-store'
import { matchesBinding, normalizeKey } from '../../shared/shortcut-map'

/**
 * 正文编辑器：CodeMirror 6 + Markdown + 中文查找替换 + 选中气泡。
 *
 * 三个容易踩的点，代码里都按下面的做法处理：
 *   · 内容回灌要防环 —— 只有「外部给的值」和「自己最后发出的值」不同才 setState，
 *     否则每敲一个字都会把内容再灌回去一遍，光标会跳。
 *   · 字号不写在 CodeMirror theme 里。theme 是挂载后才注入 <style> 的，
 *     第一帧会用浏览器默认字号重排，看起来像「打开时内容突然放大」。
 *   · basicSetup 必须 useMemo 固定引用，否则每次渲染都会重载内部扩展，搜索框直接消失。
 */

/** 内容与模式 */
interface EditorContentProps {
  content: string
  mode?: 'document' | 'prose'
  editable?: boolean
}

/** 对外回调 */
interface EditorCallbackProps {
  onChange?: (content: string) => void
  onSave?: (content: string) => Promise<void> | void
  onCharCountChange?: (count: number) => void
}

/** 引用与状态上报 */
interface EditorWiringProps {
  /** 容器下传的编辑器面契约：专注模式、状态回调、气泡动作 */
  surface: EditorSurface
  filePath?: string
  /** 把 CodeMirror view 交给外部，用于插入文本 */
  viewRef?: React.MutableRefObject<EditorView | null>
  /** 只有当前活跃的编辑器该向状态栏上报 */
  reportStatus?: boolean
  placeholder?: string
  hideStatusBar?: boolean
}

export type CodeMirrorEditorProps = EditorContentProps & EditorCallbackProps & EditorWiringProps

/** 气泡与旧回调用的字数：含空白与换行 */
const countWords = (text: string) => text.length

/** 状态栏口径：去掉空白后的字符数，与书架/主进程统计一致 */
const countChars = (text: string) => text.replace(/\s/g, '').length

/** 中文查找替换：官方对同一项给了大小写两种 key，缺哪个面板里都会中英混排 */
const SEARCH_PHRASES: Record<string, string> = Object.fromEntries(
  [
    ['Find', '查找'],
    ['Replace', '替换'],
    ['Replace all', '全部替换'],
    ['Next', '下一个'],
    ['Previous', '上一个'],
    ['All', '全部选中'],
    // 三个开关在查找栏里是 chip，短标注才排得开：Aa / 正则 / 词 是编辑器通用写法
    ['Match case', 'Aa'],
    ['Regexp', '正则'],
    ['by word', '词'],
    ['Close', '关闭'],
  ].flatMap(([en, zh]) => [
    [en, zh],
    [en.toLowerCase(), zh],
  ])
)

/**
 * 三个开关在查找栏里是 chip，只写「Aa / 正则 / 词」才排得开（编辑器通用写法）。
 * 完整含义靠 title / aria-label 补回来：鼠标停一下、读屏读一遍都知道是什么。
 */
const SEARCH_TOGGLE_TITLES = ['区分大小写（Aa）', '正则表达式（.*）', '全词匹配（按词边界）']

/**
 * 查找栏的默认 DOM 是一层平铺的孩子（查找框、三个开关、几个按钮混在一起）。
 * 之前用 grid 把十一个控件硬塞进两行，但两行共用一套列宽：第二行「全部替换/
 * 全部选中」会把第一行开关所占的那一列撑宽，于是「词」和「上一个」之间裂出一道
 * 几十像素的空档（真机上就是这个样子）。
 *
 * 这里直接把孩子按阅读顺序分装进两行，每行各自排布，列宽互不影响：
 *   第一行 查找框 · Aa · 正则 · 词 · 上一个 · 下一个 · 关闭；
 *   第二行 替换框 · 替换 · 全部替换 · 全部选中。
 *
 * CodeMirror 的 searchPanel 只在打开那一刻建一次 DOM，之后只更新值和可用状态，
 * 不会重建，所以搬一次是安全的；面板关掉时整块 DOM 一起丢掉，下次打开重新搬。
 */
const arrangeSearchPanel = (panel: Element) => {
  if (panel.querySelector('.wq-search-row')) return
  const rowOne = document.createElement('div')
  const rowTwo = document.createElement('div')
  rowOne.className = 'wq-search-row'
  rowTwo.className = 'wq-search-row'
  const pick = (selector: string) => panel.querySelector(selector)
  const into = (row: Element, el: Element | null) => {
    if (el) row.appendChild(el)
  }
  into(rowOne, pick("input[name='search']"))
  panel.querySelectorAll('label').forEach(label => into(rowOne, label))
  into(rowOne, pick("button[name='prev']"))
  into(rowOne, pick("button[name='next']"))
  into(rowOne, pick("button[name='close']"))
  into(rowTwo, pick("input[name='replace']"))
  into(rowTwo, pick("button[name='replace']"))
  into(rowTwo, pick("button[name='replaceAll']"))
  into(rowTwo, pick("button[name='select']"))
  panel.appendChild(rowOne)
  // 只读面板没有替换那一组控件，第二行就是空的，不必留一条空行
  if (rowTwo.childElementCount) panel.appendChild(rowTwo)
}

const labelSearchToggles = (view: EditorView) => {
  const panel = view.dom.querySelector('.cm-search')
  if (!panel) return
  arrangeSearchPanel(panel)
  panel.querySelectorAll('label').forEach((label, index) => {
    const title = SEARCH_TOGGLE_TITLES[index]
    if (!title) return
    label.setAttribute('title', title)
    label.querySelector('input')?.setAttribute('aria-label', title)
  })
}
/**
 * Tab 插入两个 em 空格（U+2003）= 标准中文首行缩进。
 * 用 em 空格而不是全角空格：em 在任何 Unicode 字体下都精确等于 1em，不依赖 CJK 字体。
 */
const INDENT = '\u2003\u2003'

/** Tab 绑定：插入缩进并把光标跟到缩进之后；正文不走 CodeMirror 默认的代码缩进 */
const tabIndentBinding: KeyBinding = {
  key: 'Tab',
  run: target => {
    const head = target.state.selection.main.head
    target.dispatch({
      changes: { from: head, insert: INDENT },
      selection: { anchor: head + INDENT.length },
    })
    return true
  },
}

/**
 * 自带界面件开关表：散文写作不用代码编辑器那套外壳。
 * 表本身放在 editor-shell-options.ts（纯数据，单测要直接 import），
 * 这里只留一句"为什么调这个表"的说明。
 */

export default function CodeMirrorEditor(props: CodeMirrorEditorProps) {
  const { content, mode = 'document', viewRef, filePath, surface } = props
  const { editable = true, onChange, onSave, onCharCountChange, reportStatus = false } = props
  const { focusMode } = surface
  const editorRef = useRef<ReactCodeMirrorRef>(null)
  const [value, setValue] = useState(content)
  const [editorView, setEditorView] = useState<EditorView | null>(null)
  const lastEmitted = useRef(content)
  const reportedInitial = useRef(false)
  const [selection, setSelection] = useState<SelectionRange | null>(null)

  // 同步 view 给外部；同时留一份到 state，气泡工具条要靠它读选区
  useEffect(() => {
    const view = editorRef.current?.view ?? null
    setEditorView(view)
    if (!viewRef) return
    viewRef.current = view
    return () => {
      viewRef.current = null
    }
  }, [viewRef])

  const report = useCallback(
    (text: string) => {
      onCharCountChange?.(countWords(text))
      if (reportStatus) surface.onWordsChange(countChars(text))
    },
    [onCharCountChange, reportStatus, surface]
  )

  // 外部内容变化（打开新文件、AI 回填）才灌回编辑器
  useEffect(() => {
    if (!reportedInitial.current) {
      reportedInitial.current = true
      report(content)
    }
    if (content === lastEmitted.current) return
    lastEmitted.current = content
    setValue(content)
    report(content)
  }, [content, report])

  /**
   * 气泡工具条的可见性只看「正文里的选区」，且**查找面板开着时一律不弹**。
   *
   * 不这么收的原因（实测反馈）：面板开着时点「全部选中/全部替换」，选区是在正文里
   * 变动的，气泡于是浮出来压在面板按钮上；在面板里划选文字同样会触发。
   * 查找期间的选区属于查找操作，不是「我要润色这一段」——收起来更符合意图。
   */
  const syncBubble = useCallback((view: EditorView) => {
    const main = view.state.selection.main
    const searchOpen = !!view.dom.querySelector('.cm-search')
    setSelection(main.empty || searchOpen ? null : { from: main.from, to: main.to })
  }, [])

  const handleUpdate = useCallback(
    (update: ViewUpdate) => {
      if (update.docChanged) {
        const text = update.state.doc.toString()
        lastEmitted.current = text
        onChange?.(text)
        report(text)
      }

      // 光标位置与内容变化在同一个 ViewUpdate 里，分成两个监听会报两次
      if (reportStatus && (update.docChanged || update.selectionSet)) {
        const head = update.state.selection.main.head
        const line = update.state.doc.lineAt(head)
        surface.onCaretChange(line.number, head - line.from + 1)
      }

      if (update.selectionSet || update.docChanged || update.geometryChanged) {
        syncBubble(update.view)
      }
    },
    [onChange, report, reportStatus, surface, syncBubble]
  )

  const theme = useMemo(
    () =>
      EditorView.theme({
        '&': {
          height: '100%',
          backgroundColor: 'transparent',
          fontFamily: mode === 'prose' || mode === 'document' ? 'var(--font-writing)' : 'inherit',
        },
        '.cm-scroller': {
          overflow: 'auto',
          paddingBottom: '100px',
          fontFamily: mode === 'prose' || mode === 'document' ? 'var(--font-writing)' : 'inherit',
        },
        // 680px ≈ 40 字一行：中文超过 45 字，回行容易串行。专注模式铺满，那是只看稿的场景
        '.cm-content': {
          width: '100%',
          maxWidth: focusMode ? '100%' : '680px',
          margin: '0 auto',
          padding: focusMode ? '40px 56px' : '44px 20px 0',
          lineHeight: '1.95',
          color: 'var(--color-text)',
        },
        '&.cm-focused': { outline: 'none' },
        '.cm-cursor': { borderLeftColor: 'var(--color-accent)', borderLeftWidth: '2px' },
        '.cm-activeLine': { backgroundColor: 'transparent' },
        '.cm-selectionBackground, .cm-focused .cm-selectionBackground': {
          backgroundColor: 'var(--color-hover) !important',
        },
        '.cm-line': { padding: '0' },
      }),
    [mode, focusMode]
  )

  const extensions = useMemo(() => {
    const list = [
      search({ top: true }),
      EditorView.lineWrapping,
      keymap.of([tabIndentBinding]),
      EditorState.phrases.of(SEARCH_PHRASES),
    ]
    if (mode === 'document') list.push(markdown({ base: markdownLanguage, codeLanguages: languages }))
    return list
  }, [mode])

  // 固定引用：每次渲染新建对象会让 CodeMirror 重载内部扩展，搜索框会消失
  const basicSetup = useMemo(() => {
    const setup: Partial<Record<ShellOptionKey, boolean>> = {}
    for (const flag of Object.keys(EDITOR_SHELL_OPTIONS) as ShellOptionKey[]) {
      setup[flag] = EDITOR_SHELL_OPTIONS[flag].enabled
    }
    return setup
  }, [])

  /** 查找键跟随设置（默认 Ctrl/Cmd+F）：焦点在搜索框里时官方快捷键不响应，只能靠外层捕获 */
  const toggleSearch = (event: React.KeyboardEvent) => {
    const binding = useShortcutStore.getState().bindings.findInDoc
    if (!matchesBinding(event, binding)) {
      /* 查找键可改：Ctrl+F 不能落进 CodeMirror 自带的搜索键位——
         否则「已经把查找改成 Ctrl+G」和实际行为对不上。这里把它吃掉。 */
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey &&
          normalizeKey(event.key) === 'f') {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const view = editorRef.current?.view
    if (!view) return
    if (view.dom.querySelector('.cm-search')) {
      closeSearchPanel(view)
      view.focus()
      // 面板是在这一帧之后才从 DOM 里消失的，等它真没了再按当前选区区决定气泡
      requestAnimationFrame(() => syncBubble(view))
      return
    }
    // 开面板先收气泡：否则它正好落在面板上（面板现在在文档流里，更会挡着按钮）
    setSelection(null)
    openSearchPanel(view)
    // 面板是这一帧之后才进 DOM 的，标题要等它真在了再挂
    requestAnimationFrame(() => labelSearchToggles(view))
  }

  const save = (event: React.KeyboardEvent) => {
    if (!matchesBinding(event, useShortcutStore.getState().bindings.saveDoc)) return
    // 只读预览（没有 onSave）不要吃掉快捷键：那会让用户以为"保存了"而实际什么都没发生
    if (!onSave) return
    event.preventDefault()
    void onSave(lastEmitted.current)
  }

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onKeyDownCapture={toggleSearch}
      onKeyDown={save}
    >
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div className="absolute inset-0">
          <CodeMirror
            ref={editorRef}
            value={value}
            height="100%"
            className="h-full"
            theme={theme}
            extensions={extensions}
            readOnly={!editable}
            basicSetup={basicSetup}
            onUpdate={handleUpdate}
            onCreateEditor={(view) => {
              setEditorView(view)
              // 测量打点：CodeMirror view 真正建好；两帧后记编辑器可交互
              traceMark('renderer:editor-mounted')
              afterTwoFrames(() => traceMark('renderer:interactive-editor'))
            }}
          />
        </div>
      </div>

      <EditorBubbleMenu
        view={editorView}
        selection={selection}
        mode={mode}
        filePath={filePath}
        actions={surface.bubble}
        onClose={() => setSelection(null)}
      />
    </div>
  )
}
