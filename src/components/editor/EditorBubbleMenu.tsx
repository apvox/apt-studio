import { useCallback, useEffect, useRef, useState } from 'react'
import type { EditorView } from '@uiw/react-codemirror'
import { Bold, MessageCircle, Sparkles } from 'lucide-react'
import { cn } from '../../lib/utils'
import { useAssistantName } from '../../stores/assistant-store'
import type { BubbleActions } from './editor-surface'

/**
 * 选中文字后浮出的工具条：润色/扩写/续写/对话、加粗、发给助手。
 *
 * 结构是纵向两行——上面工具条，下面「让他做什么」的输入框。
 * 输入框必须能拿到焦点，所以 onMouseDown 的 preventDefault 要放过 input/button，
 * 否则点进去光标永远进不来。
 */

const AI_ACTIONS = [
  { key: 'refine', label: '润色', color: 'text-blue-400', prompt: '润色这部分，使其更具文学感和感染力。' },
  { key: 'expand', label: '扩写', color: 'text-amber-400', prompt: '扩写这部分，增加更多细节描写和环境烘托。' },
  { key: 'continue', label: '续写', color: 'text-purple-400', prompt: '根据上下文，合理续写接下来的情节。' },
  { key: 'dialogue', label: '对话', color: 'text-emerald-400', prompt: '将这部分改写为更生动传神的对话形式。' },
] as const

const SYSTEM_PROMPT = '你是一个专业的小说编辑，请根据要求对文本进行处理，只返回处理后的文本，不要有任何解释。'
const REQUIREMENT_INPUT_ID = 'wuqiao-assistant-requirement-input'
/** 工具条高度，用来判断是否已经贴住视口上沿 */
const TOOLBAR_CLEARANCE = 45

export interface SelectionRange {
  from: number
  to: number
}

interface Props {
  view: EditorView | null
  selection: SelectionRange | null
  mode: 'document' | 'prose'
  filePath?: string
  actions: BubbleActions
  onClose: () => void
}

/** 跟随选区定位：滚轮、窗口缩放都要重算，但不能每帧都算（rAF 合并） */
function useBubblePosition(view: EditorView | null, selection: SelectionRange | null, open: boolean) {
  const [pos, setPos] = useState({ top: 0, left: 0 })
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (!open || !view || !selection) {
      setVisible(false)
      return
    }

    const scrollDOM = view.scrollDOM
    let frame = 0

    const measure = () => {
      const browserSelection = window.getSelection()
      // 浏览器选区丢了（例如点了面板）就退回用文档坐标定位
      if (!browserSelection || browserSelection.rangeCount === 0 || browserSelection.isCollapsed) {
        const coords = view.coordsAtPos(selection.from)
        if (!coords) {
          setVisible(false)
          return
        }
        setPos({ top: coords.top, left: coords.left })
        setVisible(true)
        return
      }

      const rect = browserSelection.getRangeAt(0).getBoundingClientRect()
      const viewport = scrollDOM.getBoundingClientRect()
      // 整段选区滚出视口，或宽度为 0（隐藏元素）时不显示
      if (rect.width === 0 || rect.bottom < viewport.top || rect.top > viewport.bottom) {
        setVisible(false)
        return
      }

      // 选区顶部滚到视口上沿之外时，把气泡钉在工具栏下方，直到选区底部也滚出去
      const top = Math.max(rect.top - 5, Math.min(viewport.top + TOOLBAR_CLEARANCE, rect.bottom - 10))
      setPos({ top, left: rect.left + rect.width / 2 })
      setVisible(true)
    }

    const schedule = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }

    scrollDOM.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule, { passive: true })
    // 首次要等 CodeMirror 完成排版，才拿得到正确的 Range
    frame = requestAnimationFrame(measure)

    return () => {
      scrollDOM.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [open, view, selection])

  return { pos, visible }
}

export default function EditorBubbleMenu({ view, selection, mode, filePath, actions, onClose }: Props) {
  const assistantName = useAssistantName()
  const open = selection !== null && view !== null
  const { pos, visible } = useBubblePosition(view, selection, open)

  const [preview, setPreview] = useState<string | null>(null)
  const [previewLabel, setPreviewLabel] = useState('AI')
  const [requirement, setRequirement] = useState('')
  const [sending, setSending] = useState(false)
  const [dots, setDots] = useState('.')
  const inputRef = useRef<HTMLInputElement>(null)

  const selectedText = view && selection ? view.state.sliceDoc(selection.from, selection.to) : ''

  useEffect(() => {
    if (preview !== '') return
    const timer = setInterval(() => setDots(prev => (prev.length >= 3 ? '.' : `${prev}.`)), 400)
    return () => clearInterval(timer)
  }, [preview])

  const runAction = useCallback(
    async (prompt: string, label: string) => {
      if (!selectedText.trim()) return
      setPreviewLabel(label)
      setPreview('')
      try {
        await actions.complete(
          [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: `要求：${prompt}\n\n文本：\n${selectedText}` },
          ],
          {
            onChunk: chunk => setPreview(prev => (prev ?? '') + chunk),
            onError: () => setPreview('生成失败'),
          }
        )
      } catch (error) {
        console.error('[编辑器 AI] 生成失败:', error)
        setPreview('生成失败')
      }
    },
    [selectedText, actions]
  )

  const replaceSelection = (text: string) => {
    if (!view || !selection) return
    view.dispatch({ changes: { from: selection.from, to: selection.to, insert: text } })
  }

  const acceptPreview = () => {
    if (preview) replaceSelection(preview)
    setPreview(null)
    onClose()
  }

  const rejectPreview = () => {
    setPreview(null)
    onClose()
  }

  /** 引用格式与 AgentInputBox 的 AGENT_QUOTE 一致，模型也认这个前缀 */
  const sendToAssistant = async () => {
    if (!selectedText.trim() || sending) return
    const fileName = filePath?.split(/[/\\]/).pop() ?? ''
    const quoted = `【引用】${fileName ? `${fileName}：` : ''}${selectedText}`
    const text = requirement.trim() ? `${quoted}\n\n${requirement.trim()}` : quoted

    setSending(true)
    try {
      actions.revealAgentPanel()
      await actions.submitToAgent(text)
      setRequirement('')
      onClose()
    } catch (error) {
      console.error(`[发给${assistantName}] 发送失败:`, error)
    } finally {
      setSending(false)
    }
  }

  if (!open || !visible) return null

  return (
    <div
      className="fixed z-[9990] flex -translate-x-1/2 -translate-y-full select-none flex-col gap-0.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-sidebar)] p-1 shadow-xl"
      style={{ top: pos.top, left: pos.left }}
      onMouseDown={event => {
        // 输入框和按钮要能拿焦点，只有点在空白处才阻止编辑器失焦
        if ((event.target as HTMLElement).closest('input, button')) return
        event.preventDefault()
      }}
    >
      <div className="flex items-center gap-0.5">
        {preview !== null ? (
          <div className="max-h-[260px] w-[360px] overflow-y-auto p-2">
            <div className="ui-caption mb-1.5 flex items-center gap-1 font-medium text-[var(--color-text-muted)]">
              <Sparkles size={11} className="text-[var(--color-accent)]" />
              {`${previewLabel}预览`}
            </div>
            <div
              className={cn(
                'ui-label mb-3 leading-relaxed',
                preview === '' ? 'text-[var(--color-text-muted)]' : 'whitespace-pre-wrap text-[var(--color-text-secondary)]'
              )}
            >
              {preview === '' ? `正在生成 ${dots}` : preview}
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={rejectPreview}
                className="ui-label rounded-xl border border-[var(--color-border)] px-2.5 py-1 text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-hover)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={acceptPreview}
                disabled={preview === ''}
                className="ui-label rounded-md bg-[var(--color-accent)] px-2.5 py-1 font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                ✓ 替换
              </button>
            </div>
          </div>
        ) : (
          <>
            {mode === 'document' && (
              <>
                <button
                  type="button"
                  onClick={() => replaceSelection(`**${selectedText}**`)}
                  className="rounded-xl p-1 text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-hover)]"
                  title="加粗"
                >
                  <Bold size={14} />
                </button>
                <div className="mx-1 h-3 w-px bg-[var(--color-border)]" />
              </>
            )}

            <div className="ui-caption flex items-center gap-0.5 pl-0.5 pr-1 text-[var(--color-text-muted)]">
              <Sparkles size={11} />AI
            </div>

            {AI_ACTIONS.map(action => (
              <button
                key={action.key}
                type="button"
                onClick={() => void runAction(action.prompt, action.label)}
                className={cn(
                  'flex items-center gap-1 rounded-xl p-1.5 transition-colors hover:bg-[var(--color-hover)]',
                  action.color
                )}
              >
                <span className="ui-caption tracking-widest">{action.label}</span>
              </button>
            ))}

            <div className="mx-0.5 h-3 w-px bg-[var(--color-border)]" />

            {/* 不直接发原文、也不往主输入框塞引用：只把焦点送到下面那行需求输入框 */}
            <button
              type="button"
              onClick={() => requestAnimationFrame(() => inputRef.current?.focus())}
              className="flex items-center gap-1 rounded-xl p-1.5 text-[var(--color-accent)] transition-colors hover:bg-[var(--color-hover)]"
            >
              <MessageCircle size={12} />
              <span className="ui-caption tracking-widest">发给{assistantName}</span>
            </button>
          </>
        )}
      </div>

      {preview === null && (
        <div className="flex items-center gap-1 rounded-lg border-t border-[var(--color-border)] px-1.5 pt-[5px]">
          <input
            ref={inputRef}
            id={REQUIREMENT_INPUT_ID}
            type="text"
            value={requirement}
            onChange={event => setRequirement(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.preventDefault()
                onClose()
                return
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void sendToAssistant()
              }
            }}
            placeholder="让他做什么？（Enter 发送，可留空）"
            className="ui-caption w-[240px] bg-transparent py-0.5 text-[var(--color-text)] outline-none"
          />
          <button
            type="button"
            onClick={() => void sendToAssistant()}
            disabled={sending}
            className="ui-caption shrink-0 rounded-md bg-[var(--color-accent)] px-2 py-0.5 font-medium text-white transition-opacity disabled:opacity-60"
          >
            {sending ? '发送中' : '发送'}
          </button>
        </div>
      )}
    </div>
  )
}
