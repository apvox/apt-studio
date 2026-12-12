import { useRef, useState, useEffect, useCallback } from 'react'
import type { ChangeEvent, CSSProperties, KeyboardEvent as ReactKeyboardEvent, RefObject, TextareaHTMLAttributes } from 'react'
import {
  Plus, ChevronDown, ArrowRight, Square, Pencil,
} from 'lucide-react'
import { useAgentStore } from '../../../stores/agent-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useOutsideClick } from '../../../hooks/useOutsideClick'
import { host } from '../../../services/ipc-client'
import { toast, actionToast } from '../../ui/feedback'
import SlashCommandMenu from './SlashCommandMenu'
import MentionMenu from './MentionMenu'
import { ToolbarIconBtn } from './input-toolbar'
import AttachmentBar from './AttachmentBar'
import { openLightbox } from './lightbox-controller'
import { loadAttachments, type Attachment } from './attachment'
import { summarizeSession as ocSummarizeSession } from '../../../services/wuqiao-client'
import { wuqiaoProviderNameOf, getSupportedThinkingLevels, thinkingLevelLabel } from '../../../shared/model-utils'
import { exportSessionZip } from '../../../services/session-export'
import { ContextMenuItem } from './input-menu-items'
import { appEvents } from '../../../shared/event-bus'
import type { SlashCommand, MentionTarget } from '../../../services/agent/intent-router'
import { useAutoCompact } from '../../../hooks/useAutoCompact'
import QueueDock from './QueueDock'
import PermissionControl from './PermissionControl'
import TodoPanel from './TodoPanel'
import GoalCard from './GoalCard'
import SourcePicker from './SourcePicker'
import ModelPickerMenu, { type ModelPane } from './ModelPickerMenu'
import { parseGoalInput, runGoalCommand } from './goal-command'
/* 空会话时 AgentMessage 不挂载，样式如果只挂在那边，新会话一打开就是一排裸元素。
   输入框在空态和有消息时都在，放这儿最稳。 */
import '../../../styles/agent-tools.css'
import { useCompositionGuard } from './input-composition'
import { detectInputMenu } from './input-menu-state'
import { buildContextMenuRows, type SrcKind } from './context-menu-rows'

/** 输入框最大高度（px），超出后框内滚动 */
const MAX_HEIGHT = 200
const MIN_HEIGHT = 56

/** 菜单状态：开关与过滤草稿一起存，避免出现"菜单还开着、草稿已清空"的中间态 */
type MenuState = { open: boolean; draft: string }
const MENU_IDLE: MenuState = { open: false, draft: '' }

/**
 * 让输入框跟着内容长高：最小/最大高度之间；超出后框内滚动。
 * 抽成 hook 是因为"量一次"和"跟着宽度/内容变化再量"总成对出现，
 * 分开写最容易只留后者、忘了挂载时先量一次（窄面板里第一行就会被折成两行）。
 */
function useAutoGrow(fieldRef: RefObject<HTMLTextAreaElement | null>) {
  const measure = useCallback(() => {
    const field = fieldRef.current
    if (!field) return
    field.style.height = '0px'
    const wanted = Math.min(Math.max(field.scrollHeight, MIN_HEIGHT), MAX_HEIGHT)
    field.style.height = `${wanted}px`
    field.style.overflowY = field.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden'
  }, [fieldRef])

  useEffect(() => {
    const field = fieldRef.current
    if (!field) return
    /* 挂载时宽度可能还没稳定，placeholder 会异常换行把框撑高 —— 观察一次再量 */
    const observer = new ResizeObserver(measure)
    observer.observe(field)
    measure()
    return () => observer.disconnect()
  }, [measure])

  return measure
}

/** 加号菜单的浮层几何：贴住输入卡片向上展开，够高就框内滚动 */
function contextPopoverStyle(rect: { left: number; top: number; width: number }): CSSProperties {
  return {
    width: rect.width,
    left: rect.left,
    bottom: window.innerHeight - rect.top + 6,
    maxHeight: 'min(400px, calc(100vh - 84px))',
    overflowY: 'auto',
    backgroundColor: 'var(--color-sidebar)',
    border: '1px solid var(--color-border)',
    boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
  }
}

/** 输入框外观：圆角与内距跟工具栏同一套，高度由父级量出来再写 style */
const PROMPT_FIELD_STYLE: CSSProperties = {
  color: 'var(--color-text)',
  borderRadius: 12,
  minHeight: MIN_HEIGHT,
  maxHeight: MAX_HEIGHT,
  overflowY: 'hidden',
  display: 'block',
}

type PromptFieldProps = {
  text: string
  fieldRef: RefObject<HTMLTextAreaElement | null>
  /** IME 组合态三件套，必须与 value/onChange/onKeyDown 成套挂在同一个元素上 */
  composing: Pick<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onCompositionStart' | 'onCompositionEnd' | 'onKeyUp'>
  onText: (next: string) => void
  onKey: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void
  /** 回车是换行而不是发送时，可在 placeholder 里写明退出方式 */
  newlineMode: boolean
}

/**
 * 输入框本体：只负责"把字收进来、把按键交出去"。
 *
 * 受控属性先归成一个对象再整体展开，而不是散着挂：中文输入里
 * value / onChange / onKeyDown 与组合态回调必须成套存在，漏掉任意一条
 * 都会变成"拼音打一半就被回车提交"。集中一处改，才能保证成套。
 * 自动高度仍由父级按 ref 量——那是布局问题，不是这个组件的事。
 */
function PromptField({ text, fieldRef, composing, onText, onKey, newlineMode }: PromptFieldProps) {
  const control = {
    ref: fieldRef,
    value: text,
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) => onText(event.target.value),
    onKeyDown: onKey,
    ...composing,
  }

  return (
    <textarea
      {...control}
      placeholder={newlineMode ? '输入消息（回车换行，Ctrl+Enter 发送）' : '输入消息，@ 提及，/ 使用工作流...'}
      rows={1}
      className="w-full resize-none outline-none bg-transparent ui-body leading-relaxed px-2.5 py-2.5 rounded-xl"
      style={PROMPT_FIELD_STYLE}
    />
  )
}

/**
 * Agent 输入框：卡片式容器 + 底部工具栏（加号菜单 / 权限 / 模型 / 发送）。
 *
 * 这个组件只做三件事：收集输入（文本、附件、书源选择）、把输入交给 store、
 * 决定菜单的**可见性**。命令语义在 `goal-command.ts`，模型菜单在 `ModelPickerMenu.tsx`。
 *
 * 内部按职责分块：
 *   · 键盘处理 → `handleKeyDown` 一段，组词守卫在 `input-composition.ts`；
 *   · 附件 → `handlePickFiles` + AttachmentBar；
 *   · 目标命令 → 委托 `goal-command.ts`；
 *   · 菜单三类 → 可见性推断在 `input-menu-state.ts`，加号菜单行在 `context-menu-rows.tsx`。
 */
export default function AgentInputBox() {
  const enterBehavior = useAgentStore(s => s.enterBehavior)
  const generating = useAgentStore(s => s.generating)
  const submit = useAgentStore(s => s.submit)
  const abort = useAgentStore(s => s.abort)
  const getActiveConversation = useAgentStore(s => s.getActiveConversation)
  const activeConversationId = useAgentStore(s => s.activeConversationId)
  const attachModel = useAgentStore(s => s.attachModel)
  const busyEnter = useAgentStore(s => s.busyEnter)
  const globalEffort = useAgentStore(s => s.globalEffort)
  const setThinkingEffort = useAgentStore(s => s.setThinkingEffort)
  const models = useLLMStore(s => s.models)
  const defaultModelId = useLLMStore(s => s.defaultModelId)

  const [inputText, setInputText] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  /** 选文件出问题时的提示 —— 读不出/全重复都不能静默 */
  const [attachNote, setAttachNote] = useState('')
  const [srcKind, setSrcKind] = useState<SrcKind | null>(null)
  const [compacting, setCompacting] = useState(false)

  const [showContextMenu, setShowContextMenu] = useState(false)
  const [menuIndex, setMenuIndex] = useState(0)
  const [ctxRect, setCtxRect] = useState<{ left: number; top: number; width: number } | null>(null)

  const [showModelMenu, setShowModelMenu] = useState(false)
  const [modelPane, setModelPane] = useState<ModelPane>('root')
  const [modelRect, setModelRect] = useState<{ left: number; top: number } | null>(null)

  const [slashMenu, setSlashMenu] = useState<MenuState>(MENU_IDLE)
  const [mentionMenu, setMentionMenu] = useState<MenuState>(MENU_IDLE)

  /** 两个菜单一起收起：Esc、选中条目、素材选择都走这一处 */
  const dismissMenus = useCallback(() => {
    setSlashMenu(MENU_IDLE)
    setMentionMenu(MENU_IDLE)
  }, [])

  /**
   * 编辑态：点自己发过的消息会填回原文，发送时先截掉这条及之后的记录。
   * 这是"发错了想改一句"的常规操作；只改本地 transcript（模型记忆不回退），
   * 所以横幅上要写明"会替换这条及之后的内容"，不做无声的破坏。
   */
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const contextRef = useRef<HTMLDivElement>(null)
  const modelRef = useRef<HTMLDivElement>(null)

  /* ── 输入法守卫 ──（组词期间按键的判断与回调，见 input-composition.ts） */
  const composingGuard = useCompositionGuard()

  /* 模型行里可能有"只填了 id、还没填模型名"的空行（设置页添加模型的中间态），
     直接渲染会出现一条空白项。 */
  const chatModels = models.filter(m => m.modelName.trim() !== '')
  const activeConv = getActiveConversation()
  const currentModelId = activeConv?.modelId ?? defaultModelId
  const currentModel = models.find(m => m.id === currentModelId)

  useAutoCompact(activeConv, currentModel?.contextWindow)

  const tiers = currentModel ? getSupportedThinkingLevels(currentModel) : []
  /* 状态里可能留着其它模型的档位（比如 off 换到"关不掉思考"的模型），
     显示与发送都收敛到合法值，避免"界面写 off、实际发 low"。 */
  const shownEffort = tiers.includes(globalEffort) ? globalEffort : (tiers[tiers.length - 1] ?? globalEffort)

  /* ── 自动高度 ── */
  const adjustHeight = useAutoGrow(textareaRef)
  useEffect(() => { adjustHeight() }, [inputText, adjustHeight])

  useOutsideClick(contextRef, () => setShowContextMenu(false), showContextMenu)
  useOutsideClick(modelRef, () => setShowModelMenu(false), showModelMenu)

  /* ── 切会话：输入框属于"这一段对话"，不能跟着人走 ──
     组件在空态和有消息态都挂载、不卸载，不手动复位的话，A 会话里正在编辑
     「替换这条及之后」、或者打了半句话、挂了附件，切到 B 会原样带过去；
     在 B 发送时按 A 的消息 id 去截断会找不到目标，等于悄悄发错。 */
  useEffect(() => {
    setInputText('')
    setAttachments([])
    setAttachNote('')
    setSrcKind(null)
    setEditing(null)
    setShowContextMenu(false)
    setShowModelMenu(false)
    setSlashMenu(MENU_IDLE)
    setMentionMenu(MENU_IDLE)
  }, [activeConversationId])

  /* ── 选中追问：引用放在框首，光标落到引用之后 ──
     先打的字不该被压在引用下面；也不走 handleInputChange（正文里的 @ 不该弹提及菜单）。 */
  useEffect(() => {
    return appEvents.subscribe('AGENT_QUOTE', ({ text }) => {
      setInputText(prev => (prev.trim() ? `【引用】${text}\n\n${prev}` : `【引用】${text}\n\n`))
      requestAnimationFrame(() => {
        const ta = textareaRef.current
        if (!ta) return
        ta.focus()
        const end = ta.value.length
        try { ta.setSelectionRange(end, end) } catch { /* 个别环境不支持 */ }
      })
    })
  }, [])

  /* ── 点自己发过的消息 → 编辑态：原文填回框、光标落尾 ── */
  useEffect(() => {
    return appEvents.subscribe('AGENT_EDIT_MESSAGE', ({ id, text }) => {
      setEditing({ id, text })
      setInputText(text)
      requestAnimationFrame(() => {
        const ta = textareaRef.current
        if (!ta) return
        ta.focus()
        try { ta.setSelectionRange(ta.value.length, ta.value.length) } catch { /* 个别环境不支持 */ }
      })
    })
  }, [])

  /* ── 菜单可见性：文本一变就推断当前在敲哪种菜单 ── */
  const handleInputChange = useCallback((value: string) => {
    setInputText(value)
    const menu = detectInputMenu(value)
    setSlashMenu({ open: menu.showSlash, draft: menu.slashQuery })
    setMentionMenu({ open: menu.showMention, draft: menu.mentionQuery })
  }, [])

  const handleSlashSelect = useCallback((cmd: SlashCommand) => {
    setSlashMenu(MENU_IDLE)
    if (cmd.origin === 'skill') {
      /* 技能命令要带参数，留在输入框让人接着写 */
      setInputText(`/${cmd.id} `)
    } else {
      setInputText('')
      void submit(`/${cmd.id}`)
    }
    textareaRef.current?.focus()
  }, [submit])

  const handleMentionSelect = useCallback((target: MentionTarget) => {
    setMentionMenu(MENU_IDLE)
    setInputText(prev => {
      const at = prev.lastIndexOf('@')
      const head = at >= 0 ? prev.slice(0, at) : prev
      return `${head}@${target.label} `.trimStart()
    })
    textareaRef.current?.focus()
  }, [])

  /* ── 附件：选文件 → 读盘 → 进草稿；去重按路径，读不出当场报错 ── */
  const handlePickFiles = useCallback(async () => {
    try {
      const paths = await host.invoke('dialog:open-file', {
        filters: [
          { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif'] },
          { name: '文本', extensions: ['txt', 'md', 'json', 'csv', 'ts', 'tsx', 'js', 'py', 'html'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      })
      if (!paths?.length) return
      const added = await loadAttachments(paths, attachments)
      if (!added.length) {
        setAttachNote('没有新增附件（重复选择，或文件读不出来）')
        return
      }
      setAttachNote(added.length < paths.length ? `${paths.length - added.length} 个文件没能读取` : '')
      setAttachments(prev => [...prev, ...added])
    } catch (e) {
      setAttachNote(e instanceof Error ? e.message : String(e))
    }
  }, [attachments])

  /** 压缩当前会话：wuqiao 的 summarize 契约要 providerID + modelID，一个都不能缺 */
  const compactSession = useCallback(() => {
    const conv = getActiveConversation()
    if (!conv?.wuqiaoSessionId) {
      toast.info('当前会话还没连上，无法压缩')
      return
    }
    const llm = useLLMStore.getState()
    const chosen = llm.models.find(m => m.id === (conv.modelId ?? llm.defaultModelId))
    const model = chosen
      ? { providerID: wuqiaoProviderNameOf(chosen, llm.models), modelID: chosen.modelName }
      : undefined
    setCompacting(true)
    void ocSummarizeSession(conv.wuqiaoSessionId, model).then(r => {
      setCompacting(false)
      /* 界面不会因为压缩而变样，所以成功也必须出一声——否则点了就像没点。
         用 actionToast 的 success（toast.success 在本项目是空实现，专给"界面自己变了"的场景）。 */
      if (r.success) actionToast.show({ type: 'success', message: '已触发上下文压缩，下一条消息会带着摘要', duration: 4000 })
      else toast.info(`压缩失败：${r.error || '未知原因'}`)
    }).catch(e => {
      setCompacting(false)
      toast.error(`压缩失败：${e instanceof Error ? e.message : String(e)}`)
    })
  }, [getActiveConversation])

  const exportCurrent = useCallback(() => {
    const conv = getActiveConversation()
    if (!conv) {
      toast.info('没有可导出的会话')
      return
    }
    void exportSessionZip(conv).then(r => {
      // 取消不是失败，不提示；成功要出声（保存框关掉之后屏幕上不会留下任何痕迹）
      if (r.ok) actionToast.show({ type: 'success', message: `已导出${r.path ? `：${r.path}` : ''}`, duration: 5000 })
      else if (r.error) toast.info(`导出失败：${r.error}`)
    })
  }, [getActiveConversation])

  /* ── 加号菜单：数据驱动 ──
   * 项数会随 leading/inline 过滤变化，所以键盘导航的取模必须用 visible 的长度，
   * 不能写死常量 —— 写死的话过滤一次，高亮就落到看不见的项上。 */
  const menuIsLeading = (() => {
    const caret = textareaRef.current?.selectionStart ?? 0
    return inputText.slice(0, caret).trim() === ''
  })()

  const menuRows = buildContextMenuRows({
    fillDraft: text => { setInputText(text); textareaRef.current?.focus() },
    pickFiles: handlePickFiles,
    compactSession,
    exportCurrent,
    openSourcePicker: setSrcKind,
    compacting,
    hasSession: !!activeConv,
    hasSessionId: !!activeConv?.wuqiaoSessionId,
  })

  const visibleRows = menuRows.filter(r => !r.leadingOnly || menuIsLeading)

  const pickMenuItem = useCallback((i: number) => {
    setShowContextMenu(false)
    const row = visibleRows[i]
    // 不可点的项：不执行，但把原因说一次（键盘回车也走这里）
    if (row?.disabled) {
      if (row.hint) toast.info(`${row.label}：${row.hint}`)
      return
    }
    row?.run()
  }, [visibleRows])

  /** 书源选完之后说什么 —— 挑文件、读文件、写报告都在工具里做 */
  const pickSource = useCallback((kind: SrcKind, file: { name: string; path: string }) => {
    const base = file.name.replace(/\.(txt|md)$/i, '')
    setInputText(kind === 'book'
      ? `用 novel_deconstruct 拆《${base}》：「${file.path}」。重点看开局怎么抓人、钩子怎么下。`
      : `用 novel_scan_rank 分析「${file.path}」，focus 全部。`)
    setSrcKind(null)
    textareaRef.current?.focus()
  }, [])

  /**
   * 发送 / 停止。
   *
   * `accelerated` = Ctrl(⌘)+Enter：生成中时它走另一种投递模式（默认排队 → 插话）。
   * 空闲时这个参数没有作用——发送与否只由文本和附件决定。
   */
  const handleSendOrStop = useCallback(async (accelerated = false) => {
    const intent = parseGoalInput(inputText)
    if (intent.type !== 'none') {
      const { consumed } = runGoalCommand(intent, attachments)
      if (consumed) {
        setInputText('')
        setAttachments([])
      }
      return
    }

    // 运行中 + 空输入 → 主操作是「停止」（有内容才是发送）
    if (generating && !inputText.trim()) {
      await abort()
      return
    }
    /* 只发图不写字是合法形态，判空要连附件一起判。
       附件在发送之后才清：发一半失败时草稿还在，不用重新选一遍。 */
    const text = inputText
    if (!text.trim() && attachments.length === 0) return
    /* 编辑态：先截掉这条及之后的记录，再照常发送。
       生成中不进编辑（消息那侧已拦），这里再保一道——
       否则会去截一条正在流式输出的消息。 */
    if (editing) {
      if (generating) return
      const conv = getActiveConversation()
      if (conv) useAgentStore.getState().rewindFromMessage(conv.id, editing.id)
      setEditing(null)
    }
    setInputText('')
    setAttachments([])
    await submit(text, generating ? { accelerated, attachments } : { attachments })
  }, [generating, inputText, attachments, submit, abort, editing, getActiveConversation])

  /* ── 键盘处理 ──
     顺序有语义：组词守卫最前 → 加号菜单导航 → 模型菜单导航 → /@ 菜单 Esc → 编辑态 Esc → 回车投递。
     后挂的通用 Escape 必须排在模型菜单分支之后，否则模型菜单会被直接关掉。 */
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    /* 守卫放最前面：组词中的任何键都不该被菜单导航或发送逻辑吃掉。 */
    if (composingGuard.isGuarded(e)) return

    /* 加号菜单：焦点一直在编辑器上，所以方向键必然落在这里。
       Escape 是"离开菜单"，从不选定，也不动草稿。 */
    if (showContextMenu) {
      const count = visibleRows.length
      if (e.key === 'ArrowDown' && count > 0) {
        e.preventDefault()
        setMenuIndex(i => (i + 1) % count)
        return
      }
      if (e.key === 'ArrowUp' && count > 0) {
        e.preventDefault()
        setMenuIndex(i => (i - 1 + count) % count)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setShowContextMenu(false)
        return
      }
      if (e.key === 'Enter') {
        // 回车在菜单里是"选定当前项"，不是"发送"——否则半句话就发出去了
        e.preventDefault()
        pickMenuItem(menuIndex)
        return
      }
    }

    /* 模型菜单：Esc / ← 先退已下钻的面板，根菜单再退才关。
       必须排在下面那个通用 Escape 之前，否则会被直接关掉。 */
    if (showModelMenu) {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (modelPane === 'root') setShowModelMenu(false)
        else setModelPane('root')
        return
      }
      if (e.key === 'ArrowLeft' && modelPane !== 'root') {
        e.preventDefault()
        setModelPane('root')
        return
      }
    }

    // / 与 @ 菜单的键盘由菜单组件自己处理（window 级监听）
    if (slashMenu.open || mentionMenu.open) {
      if (['ArrowUp', 'ArrowDown', 'Enter'].includes(e.key)) return
      if (e.key === 'Escape') {
        dismissMenus()
        return
      }
    }

    // 编辑态：Esc 退出，不留下半句改动
    if (e.key === 'Escape' && editing) {
      e.preventDefault()
      setEditing(null)
      setInputText('')
      return
    }

    if (e.key !== 'Enter') return
    const mod = e.ctrlKey || e.metaKey
    if (enterBehavior === 'newline') {
      // 换行档：只有带修饰键才发送，其余放行给 textarea 自己换行
      if (mod) {
        e.preventDefault()
        void handleSendOrStop(true)
      }
      return
    }
    if (!e.shiftKey) {
      e.preventDefault()
      void handleSendOrStop(mod)
    }
  }

  const canSend = inputText.trim().length > 0
  const busyDelivery = busyEnter === 'queue' ? '排队发送' : '插话发送'
  const modelLabel = currentModel?.name ?? (chatModels.length === 0 ? '未配置模型' : '选择模型')

  const openContextMenu = () => {
    setShowModelMenu(false)
    const rect = cardRef.current?.getBoundingClientRect()
    setCtxRect(rect ? { left: rect.left, top: rect.top, width: rect.width } : null)
    /* 先把键盘还给编辑器再开菜单：点完按钮焦点在按钮上，方向键就进不了 textarea */
    textareaRef.current?.focus()
    setMenuIndex(0)
    setShowContextMenu(v => !v)
  }

  const openModelMenu = () => {
    setShowContextMenu(false)
    const rect = modelRef.current?.getBoundingClientRect()
    setModelRect(rect ? { left: rect.left, top: rect.top } : null)
    if (!showModelMenu) setModelPane('root')   // 每次打开都回根，不留在上次那个面板
    setShowModelMenu(v => !v)
  }

  return (
    <div className="flex flex-col">
      {/* 任务清单 / 目标 / 排队条在卡片**外面**、上方 —— 它们是独立面板，不是输入框的内饰。
          顺序：Todo（更持久）→ Goal → Queue（更临时）→ 输入卡片。 */}
      <TodoPanel conversation={activeConv} />
      <GoalCard conversation={activeConv} />
      <QueueDock conversation={activeConv} />

      <div
        ref={cardRef}
        className="relative flex flex-col p-2 rounded-xl border border-[var(--color-border)] focus-within:border-[var(--color-focus-ring)]"
        style={{ backgroundColor: 'var(--color-hover)' }}
      >
        {slashMenu.open && (
          <SlashCommandMenu draft={slashMenu.draft} onRun={handleSlashSelect} onDismiss={() => setSlashMenu(MENU_IDLE)} />
        )}
        {mentionMenu.open && (
          <MentionMenu keyword={mentionMenu.draft} onPick={handleMentionSelect} onDismiss={() => setMentionMenu(MENU_IDLE)} />
        )}

        {/* 加号菜单：撑满输入卡片宽度（固定定位，不被面板 overflow 截断） */}
        {showContextMenu && ctxRect && (
          <div
            role="menu"
            aria-activedescendant={`ctx-menu-${menuIndex}`}
            className="fixed z-[9999] py-0.5 rounded-xl shadow-lg"
            style={contextPopoverStyle(ctxRect)}
          >
            {(['add', 'cmd'] as const).map(section => {
              const rows = visibleRows.filter(r => r.section === section)
              if (!rows.length) return null
              return (
                <div key={section}>
                  <div className="ui-caption px-2 pt-1.5 pb-0.5" style={{ color: 'var(--color-text-muted)' }}>
                    {section === 'add' ? '添加' : '指令'}
                  </div>
                  {rows.map(row => {
                    // 索引取 visibleRows 的下标，不是 menuRows 的
                    const idx = visibleRows.indexOf(row)
                    return (
                      <ContextMenuItem
                        key={row.key}
                        id={`ctx-menu-${idx}`}
                        active={menuIndex === idx}
                        icon={row.icon}
                        label={row.label}
                        desc={row.desc}
                        disabled={row.disabled}
                        hint={row.hint}
                        onClick={() => pickMenuItem(idx)}
                      />
                    )
                  })}
                </div>
              )
            })}
          </div>
        )}

        <AttachmentBar
          items={attachments}
          onRemove={id => setAttachments(prev => prev.filter(a => a.id !== id))}
          onPreview={item => openLightbox(item.url, item.name)}
        />
        {/* 编辑态：说清"发送会替换哪些"，不然会以为是普通再发一句 */}
        {editing && (
          <div className="agent-edit-banner">
            <Pencil size={11} />
            <span>正在改你发过的这条 · 发送会替换这条及之后的内容</span>
            <button
              onClick={() => { setEditing(null); setInputText('') }}
              className="agent-edit-cancel"
            >
              取消
            </button>
          </div>
        )}
        {attachNote && (
          <div className="ui-caption mb-1" style={{ color: 'var(--color-warning, #d29922)' }}>{attachNote}</div>
        )}

        <PromptField
          text={inputText}
          fieldRef={textareaRef}
          composing={composingGuard.compositionHandlers}
          onText={handleInputChange}
          onKey={handleKeyDown}
          newlineMode={enterBehavior === 'newline'}
        />

        {/* 工具栏不分行：一换行整条会被顶高，看着像错位；窄到极限由各控件自己 truncate */}
        <div className="flex items-center justify-between gap-2 px-1 mt-0.5">
          <div className="flex items-center gap-0.5 min-w-0 flex-1">
            <div ref={contextRef}>
              <ToolbarIconBtn title="添加文件或调用指令" onClick={openContextMenu}>
                <Plus size={14} />
              </ToolbarIconBtn>
            </div>
            {/* 权限和模型留在这一行、不进加号菜单：
                它们显示的是**状态**（当前档位、当前模型），用错模型花钱、用错权限放权，
                这种答案值得一直露在外面；挪进菜单就变成"开一次才看得见"。 */}
            <PermissionControl />
          </div>

          <div className="flex items-center gap-1 flex-shrink-0">
            {/* 最小宽度地板：这一行一挤最先被牺牲的就是模型名，缩到能读出来为止 */}
            <div ref={modelRef} className="relative" style={{ flex: '0 1 auto', minWidth: '7.5em' }}>
              <button
                onClick={openModelMenu}
                className="flex items-center gap-1 py-1 pl-1.5 pr-1.5 rounded-xl ui-body min-w-0 w-full transition-colors"
                style={{ color: 'var(--color-text-secondary)', opacity: 0.75, overflow: 'hidden' }}
                onMouseEnter={e => { e.currentTarget.style.backgroundColor = 'var(--color-hover)'; e.currentTarget.style.opacity = '1' }}
                onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.opacity = '0.75' }}
              >
                <span
                  className="flex-1 truncate min-w-0 select-none"
                  title={modelLabel}
                  style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                  {modelLabel}
                </span>
                {/* 模型名 · 档位；窄了只缩名字，档位那截保住 */}
                {tiers.length > 0 && (
                  <span
                    className="flex-shrink-0 ui-caption select-none"
                    style={{ color: 'var(--color-text-muted)', opacity: 0.9 }}
                    title={`推理等级：${thinkingLevelLabel(shownEffort)}（点开可改）`}
                  >
                    · {thinkingLevelLabel(shownEffort)}
                  </span>
                )}
                <ChevronDown size={13} strokeWidth={1.5} className="flex-shrink-0" />
              </button>

              {showModelMenu && modelRect && (
                <ModelPickerMenu
                  models={chatModels}
                  current={currentModel}
                  currentModelId={currentModelId}
                  tiers={tiers}
                  effort={shownEffort}
                  anchor={modelRect}
                  pane={modelPane}
                  onPane={setModelPane}
                  onPickModel={id => { attachModel(getActiveConversation()?.id ?? '', id); setShowModelMenu(false) }}
                  onPickEffort={lv => { setThinkingEffort(lv); setShowModelMenu(false) }}
                />
              )}
            </div>

            {generating && canSend && (
              <span className="ui-caption mr-0.5 whitespace-nowrap" style={{ color: 'var(--color-text-muted)' }}>
                {busyDelivery}
              </span>
            )}

            {/* 运行中 + 有内容 = 发送（按投递模式），运行中 + 空 = 停止 */}
            <button
              onClick={() => void handleSendOrStop()}
              disabled={!generating && !canSend}
              className="flex items-center justify-center w-7 h-7 transition-all duration-150 rounded-xl"
              style={{
                borderRadius: 'var(--radius-md)',
                backgroundColor: generating
                  ? (canSend ? 'var(--color-accent)' : 'var(--color-text-secondary)')
                  : (canSend ? 'var(--color-accent)' : 'rgba(128,128,128,0.3)'),
                color: '#ffffff',
                cursor: !generating && !canSend ? 'not-allowed' : 'pointer',
                opacity: !generating && !canSend ? 0.5 : 1,
              }}
              title={generating ? (canSend ? `${busyDelivery}（Ctrl+Enter 用另一种模式）` : '停止生成') : '发送消息'}
            >
              {generating && !canSend
                ? <Square size={10} fill="currentColor" />
                : <ArrowRight size={13} strokeWidth={2.5} />}
            </button>
            {/* 右侧按钮组到此收口 */}
          </div>
        </div>
      </div>

      {srcKind && (
        <SourcePicker kind={srcKind} onClose={() => setSrcKind(null)} onPick={f => pickSource(srcKind, f)} />
      )}
    </div>
  )
}
