/**
 * 对话流里的一条消息：按角色与携带内容选择对应的呈现形态。
 *
 * 本人发出的消息收成靠右的气泡；助手回复在左侧铺 Markdown 正文。
 * 一轮里的思考、技能、网页、读写、命令等过程统一收进顶部一个总组：
 * 运行中只露一行动态状态，结束后默认收起，点开才是步骤列表。
 *
 * 右键菜单：用户消息给「复制 / 编辑重发 / 删除」；助手消息只给「追问选中 / 删除」，
 * 回答与步骤不提供复制入口（用户明确说不需要）。点别处或再右键一次收起。
 */
import { memo, useRef, useState, type CSSProperties } from 'react'
import type { AgentMessage as AgentMessageType } from '../../../stores/agent-store'
import { useAgentStore } from '../../../stores/agent-store'
import { StreamingCursor } from '../../ui/MarkdownContent'
import ProcessGroup, { type ProcessStep } from './ProcessGroup'
import { openLightbox } from './lightbox-controller'
import ArtifactCard from './ArtifactCard'
import { Copy, Trash2, RotateCcw, MessageSquare, FileText, AlertTriangle, Pencil, TextSelect } from 'lucide-react'
import LoadingDots from './LoadingDots'
import ContextInjectionRow from './ContextInjectionRow'
import { appEvents } from '../../../shared/event-bus'
import '../../../styles/agent-tools.css'
import UserLongText from './message-long-text'
import MarkdownContent from '../../ui/MarkdownContent'

interface Props {
  message: AgentMessageType
}

/**
 * 本人气泡的表面配色：淡 accent 铺底加一圈细描边，正文沿用基础文字色。
 * 抽到模块级常量，是因为这套配色只服务用户气泡，避免内联对象在 JSX 里重复展开。
 */
const userBubbleSurface: CSSProperties = {
  border: '1px solid rgba(var(--color-accent-rgb), 0.2)',
  color: 'var(--color-text)',
  backgroundColor: 'rgba(var(--color-accent-rgb), 0.12)',
}

export default memo(function AgentMessage({ message }: Props) {
  const { role, content, streaming, thinking, thinkingContent, toolCalls, artifacts, parts } = message
  const [menu, setMenu] = useState<{ x: number; y: number; hasSel: boolean } | null>(null)
  /** 正文节点：右键「全选本条」要有一个确切的范围起点 */
  const bodyRef = useRef<HTMLDivElement>(null)
  // 错误重试：失败后提供恢复选项
  const retryLast = useAgentStore(s => s.retryLast)
  // 生成中不允许"编辑重发"：发送会截断记录，正在流的那条首当其冲
  const generating = useAgentStore(s => s.generating)

  /** 当前有没有真的选中东西（用户消息的「复制」据此决定复制选区还是整条） */
  const selectedText = () => (window.getSelection()?.toString() || '').trim()

  /**
   * 右键菜单。
   *
   * Electron 没有系统自带的右键菜单，只能自己画一个。用户消息需要复制入口：
   * 「复制」优先复制选区，没有选区才退回整条；「全选本条」留给长粘贴整段带走。
   * 助手消息不给这几条——回答与步骤不需要复制入口，正文仍可拖选。
   */
  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    setMenu({ x: e.clientX, y: e.clientY, hasSel: !!selectedText() })
  }

  const writeClipboard = async (text: string) => {
    try { await navigator.clipboard.writeText(text) } catch { /* 忽略 */ }
  }

  const handleCopy = async () => {
    await writeClipboard(selectedText() || content || '')
    setMenu(null)
  }

  const handleSelectAll = () => {
    const el = bodyRef.current
    if (el) {
      const range = document.createRange()
      range.selectNodeContents(el)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
    setMenu(null)
  }

  const handleDelete = () => {
    const conv = useAgentStore.getState().getActiveConversation()
    if (conv) useAgentStore.getState().removeMessage(conv.id, message.id)
    setMenu(null)
  }

  /** 编辑重发：原文回填输入框，发送时截断这条及之后（见 AgentInputBox 的编辑态） */
  const handleEdit = () => {
    appEvents.publish('AGENT_EDIT_MESSAGE', { id: message.id, text: content })
    setMenu(null)
  }

  /** 单点自己的消息 = 想改这句；正在选字（拖选后 mouseup）不算 */
  const handleBubbleClick = () => {
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    if (streaming || generating) return
    handleEdit()
  }

  // 选中追问：选中文本→事件→输入框引用
  const handleQuote = () => {
    const sel = selectedText()
    if (sel) appEvents.publish('AGENT_QUOTE', { text: sel.slice(0, 2000) })
    setMenu(null)
  }

  // 右键菜单（fixed 置顶）
  const menuEl = menu && (
    <>
      <div className="fixed inset-0 z-[9999]" style={{ backgroundColor: 'transparent' }} onClick={() => setMenu(null)} onContextMenu={(e) => { e.preventDefault(); setMenu(null) }} />
      <div
        className="fixed z-[10000] py-1 rounded-xl shadow-lg min-w-[132px]"
        style={{
          top: menu.y,
          left: menu.x,
          backgroundColor: 'var(--color-sidebar)',
          border: '1px solid var(--color-border)',
          boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
        }}
      >
        {/* 复制 / 全选只给用户消息：助手回答与步骤不需要复制入口。
            追问选中、删除这条两条对所有消息都保留。 */}
        {role === 'user' && (
          <>
            <button className="msg-menu-item" onClick={() => void handleCopy()}>
              <Copy size={12} /> {menu.hasSel ? '复制选中' : '复制'}
            </button>
            {!menu.hasSel && (
              <button className="msg-menu-item" onClick={() => void writeClipboard(content || '').then(() => setMenu(null))}>
                <Copy size={12} /> 复制整条
              </button>
            )}
            <button className="msg-menu-item" onClick={handleSelectAll}>
              <TextSelect size={12} /> 全选本条
            </button>
          </>
        )}
        {menu.hasSel && (
          <button className="msg-menu-item" onClick={handleQuote}>
            <MessageSquare size={12} /> 追问选中
          </button>
        )}
        {role === 'user' && !streaming && !generating && (
          <button className="msg-menu-item" onClick={handleEdit}>
            <Pencil size={12} /> 编辑重发
          </button>
        )}
        <button className="msg-menu-item" data-danger="" onClick={handleDelete}>
          <Trash2 size={12} /> 删除这条
        </button>
      </div>

    </>
  )

  if (role === 'user') {
    return (
      <>
        <div className="msg-row flex justify-end min-w-0" onContextMenu={handleContextMenu}>
          {/* 悬停才露的小动作条：复制 / 编辑。放在气泡左侧，
              和"点气泡 = 编辑"是一回事，只是把可发现性补上 */}
          <div className="msg-actions">
            <button className="msg-action" title="复制这条" onClick={(e) => { e.stopPropagation(); void writeClipboard(content || '') }}>
              <Copy size={12} />
            </button>
            {!streaming && !generating && (
              <button className="msg-action" title="编辑后重发" onClick={(e) => { e.stopPropagation(); handleEdit() }}>
                <Pencil size={12} />
              </button>
            )}
          </div>
          <div
            ref={bodyRef}
            onClick={handleBubbleClick}
            title={streaming || generating ? undefined : '点一下可以改这句再发'}
            /* 去掉 ui-body（= 0.75rem × 13px 根字号 = 9.75px，小得离谱）。
               气泡字号和正文同号，字号靠 .agent-user-bubble 这个类给。 */
            className="agent-user-bubble max-w-[88%] px-3 py-2 rounded-2xl leading-relaxed break-words whitespace-pre-wrap"
            style={userBubbleSurface}
          >
            <UserLongText text={content || ''} />
            {/* 消息里的附件：文件与图片放在同一个靠右、可换行的排列中，并保持来源顺序。
                消息仅有一张图片且没有其他附件时，图片按长边 240px 渲染
                （宽高比钳制在 [0.25, 4]，从不放大）；
                消息有多个附件时，每张图片显示为固定 64px 方块，与 240×64px 文件卡同排。

                ⚠️ 判据是"附件总数 === 1 且那一张是图片" —— 不是"图片数 === 1"。
                   （有两张图时要走"多个附件"那一档。） */}
            {message.attachments && message.attachments.length > 0 && (
              <div className={`msg-atts ${message.attachments.length === 1 && message.attachments[0].kind === 'image' ? 'msg-atts-single' : ''}`}>
                {message.attachments.map(a => (
                  a.kind === 'image' ? (
                    <img
                      key={a.id}
                      className="msg-att-img"
                      src={a.url}
                      alt={a.name}
                      title={a.name}
                      onClick={(e) => { e.stopPropagation(); openLightbox(a.url, a.name) }}
                    />
                  ) : (
                    <span className="msg-att-file" key={a.id} title={a.name}>
                      <FileText size={13} />
                      <span className="msg-att-file-name">{a.name}</span>
                    </span>
                  )
                ))}
              </div>
            )}
          </div>
        </div>
            {/* 这一轮注入了什么（ContextInjectionRow）。
                放在用户气泡下面：它是这条消息的一部分——"你发的这句话，
                实际带着这些东西一起送过去了"。 */}
            {message.contextBlocks && message.contextBlocks.length > 0 && (
              <div style={{ width: '100%', marginTop: 2 }}>
                <ContextInjectionRow blocks={message.contextBlocks} />
              </div>
            )}
        {menuEl}
      </>
    )
  }

  // 助手消息
  // 是否有有序片段（决定走"交错渲染"还是"三段式"）
  const hasParts = !!(parts && parts.length > 0)

  /**
   * 把一轮里的思考与工具调用收成同一个过程总组。
   *
   * `parts` 记录的是事件到达顺序，但正文段不进门：用户要的是
   * 「所有过程收一起、回答留在总组外」。所以这里只取 think / tool，
   * text 段继续按顺序铺在总组下面。
   *
   * 思考段的 id 带消息 id，避免不同消息的 `t0` 共用同一份展开态。
   */
  const processSteps: ProcessStep[] = []
  if (hasParts) {
    parts!.forEach((p, i) => {
      const last = i === parts!.length - 1
      if (p.k === 'think') {
        processSteps.push({
          kind: 'think',
          id: `think:${message.id}:t${i}`,
          text: p.text,
          streaming: !!(streaming && thinking && last),
        })
        return
      }
      if (p.k === 'tool') {
        const tc = toolCalls?.find((x) => x.id === p.id)
        if (tc) processSteps.push({ kind: 'tool', id: tc.id, toolCall: tc })
      }
    })
  } else {
    if (thinkingContent) {
      processSteps.push({
        kind: 'think',
        id: `think:${message.id}:legacy`,
        text: thinkingContent,
        streaming: !!(thinking && streaming),
      })
    }
    for (const tc of toolCalls || []) {
      processSteps.push({ kind: 'tool', id: tc.id, toolCall: tc })
    }
  }

  const textParts = hasParts
    ? parts!.flatMap((p, i) => (p.k === 'text' ? [{ part: p, index: i }] : []))
    : []
  const lastTextIndex = textParts.length > 0 ? textParts[textParts.length - 1].index : -1

  return (
    <>
      <div className="msg-row flex justify-start min-w-0" onContextMenu={handleContextMenu}>
        {/* 助手消息不提供「复制」入口（用户明确说步骤/回答不需要复制）。
            正文仍可正常拖选；要带走内容用系统选择 + 复制即可，
            界面不为它挂 hover 按钮，也不需要 `.msg-actions--float`。 */}
        <div
          ref={bodyRef}
          className="agent-msg-body max-w-full ui-body leading-relaxed break-words w-full"
          style={{ color: 'var(--color-text)' }}
        >
          {/* 过程总组：运行中只有一行并实时更新；结束后仍是一行，点开才是步骤列表。
              正文回答不并进这里，继续按下面的 text 段渲染。 */}
          {processSteps.length > 0 && (
            <ProcessGroup
              groupId={message.id}
              steps={processSteps}
              running={!!streaming}
            />
          )}

          {hasParts ? (
            <>
              {textParts.map(({ part, index }) => (
                <MarkdownContent
                  key={`m${index}`}
                  content={part.text}
                  streaming={streaming && index === lastTextIndex}
                />
              ))}
              {/* 补：parts 里没有正文段、但 content 有内容的情况。
                  parts 只记录流式 delta（思考/工具/正文），错误提示是直接写 content 的；
                  判据由 `message.isError` 字段标识，不看文案前缀。
                  注释里不引用真实文案 —— 文案一改注释就过期。
                  ★ 这条兜底本身仍然必要：错误消息走的是 content、不走 parts。 */}
              {content && !parts!.some((p) => p.k === 'text')
                /* 防一手：万一把思考写进了 content（历史会话 / 上游异常），
                   别再把同一段话当正文重贴一遍。 */
                && content.trim() !== (thinkingContent || '').trim() && (
                <MarkdownContent content={content} streaming={streaming} />
              )}
            </>
          ) : content ? (
            <MarkdownContent content={content} streaming={streaming} />
          ) : streaming && thinking && !thinkingContent ? (
            // 统一动画：有过程组时动画在总组摘要行——这里不再重复"思考中"
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <LoadingDots />
              <span className="ui-caption" style={{ color: 'var(--color-text-muted)' }}>思考中</span>
            </span>
          ) : streaming ? (
            <StreamingCursor />
          ) : null}

          {/* 产物：**这一轮跑完**才显示（运行中不插卡，见 event-handlers 的账本说明）。
              多份文件时给一个组头，扫一眼知道这一轮动了几处；单份不套壳，就是一行卡片。 */}
          {!streaming && artifacts && artifacts.length > 0 && (
            artifacts.length === 1 ? (
              <ArtifactCard artifact={artifacts[0]} />
            ) : (
              <div className="artifact-summary">
                <div className="artifact-summary-head">
                  本次产物
                  <span className="artifact-summary-count">{artifacts.length} 个文件</span>
                </div>
                {artifacts.map((art, i) => (
                  <ArtifactCard key={`${art.path || art.name}-${i}`} artifact={art} />
                ))}
              </div>
            )
          )}

          {/* 中断说明：读盘时补上的（见 persist.ts 的 settleMessagesOnLoad）。
              它是事实，不是错误——中性一行，不带红字、不带重试；
              空回复那种情况走下面的 isError 分支，另外给重试。 */}
          {!streaming && message.interrupted && (
            <div className="step-note is-interrupted">上一轮在应用重启时中断，没有走完</div>
          )}

          {/* 不放「X 入 · Y 出」（TurnUsagePanel）：
              每轮用量挂在每一轮回复下面，一条长对话会重复十几遍同一信息，属于多余展示。
              （数据没丢：`message.turnUsage` 仍在，只是不在消息流里重复显示。） */}

          {/* 错误重试：错误消息显示重试按钮——重发最后用户消息。
              判据读结构化字段 `message.isError`，不看文案前缀
              （原因见 agent-store 里 `AgentMessage.isError` 的说明 ——
              拿"正文第一个字符"当协议标记，会被"正文里本来就提到那个符号"的正常回复误判）。
              用 AlertTriangle 图标（图标跟着这行的语义色走）。 */}
          {!streaming && message.isError && (
            <div className="mt-2 flex items-center gap-2">
              <span className="inline-flex items-center gap-1 ui-caption" style={{ color: 'var(--color-error, #ef4444)' }}>
                <AlertTriangle size={11} strokeWidth={1.5} />错误
              </span>
              <button
                onClick={() => retryLast()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg ui-caption transition-colors"
                style={{ color: 'var(--color-accent)', backgroundColor: 'var(--color-hover)' }}
                onMouseEnter={e => { e.currentTarget.style.opacity = '0.8' }}
                onMouseLeave={e => { e.currentTarget.style.opacity = '1' }}
              >
                <RotateCcw size={11} /> 重试
              </button>
            </div>
          )}

        </div>
      </div>
      {menuEl}
    </>
  )
})
