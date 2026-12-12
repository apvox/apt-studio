import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Brain, ChevronRight } from 'lucide-react'
import { host } from '../../services/ipc-client'

/**
 * Markdown 轻量渲染：标题、列表、引用、分隔线、代码块、表格、行内强调，外加 <think> 折叠块。
 *
 * 为什么不引 markdown 库：对话流每来一片就要重渲一次，整篇解析 + AST 的开销在这里是纯浪费；
 * 这里只认模型实际会产出的那几种结构，剩下的按段落原样显示，不会吞字。
 */

interface Props {
  content: string
  streaming?: boolean
}

type Segment = { type: 'think' | 'markdown'; content: string }

// ── <think> 拆分 ────────────────────────────────────────────

const THINK_TAG = /<(\/?)think>/gi

/**
 * 按 <think>…</think> 切成 markdown / think 交替的段落。
 * 未闭合（流式途中）时剩余全部算思考内容；重复出现的 <think> 直接并入当前思考块，
 * 不会像「先找开标签再找闭标签」那样在嵌套/重复标签上错位。
 */
function splitThinking(content: string): Segment[] {
  const segments: Segment[] = []
  let cursor = 0
  let inThink = false
  let buffer = ''

  const flush = (type: Segment['type']) => {
    if (type === 'think') {
      if (buffer) segments.push({ type, content: buffer })
    } else {
      const text = buffer.trim()
      if (text) segments.push({ type, content: text })
    }
    buffer = ''
  }

  THINK_TAG.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = THINK_TAG.exec(content)) !== null) {
    buffer += content.slice(cursor, match.index)
    cursor = match.index + match[0].length

    const isClosing = match[1] === '/'
    if (!isClosing && !inThink) {
      flush('markdown')
      inThink = true
    } else if (isClosing && inThink) {
      flush('think')
      inThink = false
    }
    // 同类标签重复出现：不改状态，留着给下一次真正的切换
  }

  buffer += content.slice(cursor)
  flush(inThink ? 'think' : 'markdown')

  return segments.length > 0 ? segments : [{ type: 'markdown', content }]
}

// ── 行内格式 ────────────────────────────────────────────────

const INLINE_TOKEN = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g

function renderInline(text: string): ReactNode {
  const nodes: ReactNode[] = []
  let last = 0
  let match: RegExpExecArray | null

  INLINE_TOKEN.lastIndex = 0
  while ((match = INLINE_TOKEN.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    const token = match[0]

    if (token.startsWith('**')) {
      nodes.push(
        <strong key={match.index} className="font-semibold text-[var(--color-text)]">
          {token.slice(2, -2)}
        </strong>
      )
    } else if (token.startsWith('`')) {
      nodes.push(
        <code
          key={match.index}
          className="ui-label rounded border border-[var(--color-border)] bg-[var(--color-hover)] px-1 py-0.5 font-mono text-[var(--color-accent)]"
        >
          {token.slice(1, -1)}
        </code>
      )
    } else {
      nodes.push(<em key={match.index}>{token.slice(1, -1)}</em>)
    }
    last = match.index + token.length
  }

  if (last < text.length) nodes.push(text.slice(last))
  return nodes.length === 1 && typeof nodes[0] === 'string' ? nodes[0] : nodes
}

// ── 块级结构 ────────────────────────────────────────────────

const HEADING = /^(#{1,3}) (.*)$/
const BULLET = /^[-*+] (.*)$/
const ORDERED = /^(\d+)\. (.*)$/
const RULE = /^(?:-{3,}|={3,})$/

/** 标题级别 → 排版类；正则只认一到三级，更深的标记不会落到这里 */
const HEADING_CLASS: Record<number, string> = {
  1: 'ui-emphasis font-bold',
  2: 'ui-body font-semibold',
  3: 'ui-body font-medium',
}

function renderBlocks(text: string): ReactNode[] {
  const lines = text.split('\n')
  const blocks: ReactNode[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]
    const fence = line.startsWith('```')

    if (fence) {
      const lang = line.slice(3).trim()
      index += 1
      const code: string[] = []
      while (index < lines.length && !lines[index].startsWith('```')) {
        code.push(lines[index])
        index += 1
      }
      blocks.push(<CodeBlock key={`code-${index}`} lang={lang} code={code.join('\n')} />)
      index += 1 // 跳过收尾的 ```
      continue
    }

    const heading = HEADING.exec(line)
    if (heading) {
      const level = heading[1].length
      const className = HEADING_CLASS[level]
      blocks.push(
        <div key={index} className={`mt-3 mb-1 text-[var(--color-text)] ${className}`}>
          {renderInline(heading[2])}
        </div>
      )
      index += 1
      continue
    }

    if (line.trimStart().startsWith('|')) {
      const tableLines = [line]
      while (index + 1 < lines.length && lines[index + 1].trimStart().startsWith('|')) {
        index += 1
        tableLines.push(lines[index])
      }
      blocks.push(<Table key={`table-${index}`} lines={tableLines} />)
      index += 1
      continue
    }

    const bullet = BULLET.exec(line)
    if (bullet) {
      blocks.push(
        <div key={index} className="my-1 flex gap-2">
          <span className="mt-px shrink-0 text-[var(--color-text-muted)]">•</span>
          <span>{renderInline(bullet[1])}</span>
        </div>
      )
      index += 1
      continue
    }

    const ordered = ORDERED.exec(line)
    if (ordered) {
      blocks.push(
        <div key={index} className="my-1 flex gap-2">
          <span className="min-w-[16px] shrink-0 tabular-nums text-[var(--color-text-muted)]">{ordered[1]}.</span>
          <span>{renderInline(ordered[2])}</span>
        </div>
      )
      index += 1
      continue
    }

    if (RULE.test(line)) {
      blocks.push(<hr key={index} className="my-2 border-[var(--color-border)]" />)
      index += 1
      continue
    }

    if (line.startsWith('> ')) {
      blocks.push(
        <div
          key={index}
          className="ui-label my-1 border-l-[3px] border-[var(--color-accent)] py-0.5 pl-3 italic text-[var(--color-text-secondary)]"
        >
          {renderInline(line.slice(2))}
        </div>
      )
      index += 1
      continue
    }

    if (line.trim() === '') {
      blocks.push(<div key={index} className="h-3" />)
      index += 1
      continue
    }

    blocks.push(
      <p key={index} className="my-1.5 leading-[1.9]">
        {renderInline(line)}
      </p>
    )
    index += 1
  }

  return blocks
}

// ── 主体 ────────────────────────────────────────────────────

export default function MarkdownContent({ content, streaming }: Props) {
  const segments = useMemo(() => splitThinking(content), [content])
  const boxRef = useRef<HTMLDivElement>(null)

  /**
   * 收流完成后比对「DOM 里实际文字」与「应显示文字」，只记日志不改渲染。
   *
   * 用户报过「复制是完整的、看到的却是截断的」。曾经加过「检测到短缺就换 key 重挂」，
   * 那是猜——真根因是 agent-store 显示走 parts、复制走 content 两套数据源不一致，
   * 已在流收尾处用 finalParts 重建修掉。兜底留着只会掩盖真问题。
   *
   * 折叠的 think 块内容不在 DOM 里，所以只用 markdown 段算期望长度；
   * markdown 符号（**、#、-）不进 textContent，因此给 40% 的容差。
   * 长度写进 dataset：F12 选中那条消息就能看到期望值 vs 实际值。
   */
  useEffect(() => {
    if (streaming) return
    const frame = requestAnimationFrame(() => {
      const el = boxRef.current
      if (!el) return

      const strip = (value: string) => value.replace(/\s+/g, '').length
      const expected = segments.reduce(
        (sum, segment) => (segment.type === 'markdown' ? sum + strip(segment.content) : sum),
        0
      )
      const actual = strip(el.textContent ?? '')
      el.dataset.renderLen = String(actual)
      el.dataset.contentLen = String(expected)

      const suspicious = expected > 0 && actual > 0 && actual < expected * 0.6
      if (!suspicious) {
        delete el.dataset.renderShort
        return
      }

      el.dataset.renderShort = '1'
      console.error('[MarkdownContent] 渲染长度异常：DOM 比内容短很多', {
        expected,
        actual,
        segments: segments.length,
        head: content.slice(0, 60),
        tail: content.slice(-60),
      })

      // 落盘：console 的日志用户不一定抓得到。渲染层没有 require/fs，必须走 IPC
      void host.invoke(
        'diag:log',
        'render.log',
        `${new Date().toISOString()} 端=渲染短缺 期望=${expected} 实际=${actual} 段数=${segments.length} 头=${content
          .slice(0, 40)
          .replace(/\n/g, ' ')} 尾=${content.slice(-40).replace(/\n/g, ' ')}`
      ).catch(() => {})
    })
    return () => cancelAnimationFrame(frame)
  }, [content, streaming, segments])

  return (
    <div className="assistant-content w-full" ref={boxRef}>
      {segments.map((segment, index) =>
        segment.type === 'think' ? (
          <ThinkingBlock
            key={`think-${index}`}
            content={segment.content}
            streaming={streaming && index === segments.length - 1}
          />
        ) : (
          <Fragment key={`md-${index}`}>{renderBlocks(segment.content)}</Fragment>
        )
      )}
      {streaming && <StreamingCursor />}
    </div>
  )
}

// ── 流式光标 ────────────────────────────────────────────────

/** 必须用 index.css 里真实存在的 ai-stream-blink；之前写的 keyframes 全项目没有定义，静默不动 */
export function StreamingCursor() {
  return (
    <span className="ml-0.5 inline-block h-3 w-[3px] rounded-sm bg-[var(--color-accent)] align-middle [animation:ai-stream-blink_0.7s_ease-in-out_infinite]" />
  )
}

// ── 代码块 ──────────────────────────────────────────────────

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false)
  const resetTimer = useRef<number | null>(null)

  /* 组件先卸载时把复位定时器收掉：回调里 setState 落在已卸载组件上，
     在 React 18 之外会直接报警告。 */
  useEffect(() => () => {
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current)
  }, [])

  const copy = () => {
    navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopied(true)
        if (resetTimer.current !== null) window.clearTimeout(resetTimer.current)
        resetTimer.current = window.setTimeout(() => {
          resetTimer.current = null
          setCopied(false)
        }, 1200)
      })
      .catch(() => {
        // 剪贴板被拒（非聚焦/无权限）时保持原状，别假装成功
      })
  }

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-[var(--color-border)]">
      <div className="flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-hover)] px-3 py-1.5">
        <span className="ui-caption font-mono text-[var(--color-text-muted)]">{lang || 'text'}</span>
        <button
          type="button"
          onClick={copy}
          className="ui-caption rounded px-2 py-0.5 text-[var(--color-text-secondary)] opacity-60 transition-opacity hover:bg-[var(--color-border)] hover:opacity-100"
        >
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="ui-label m-0 whitespace-pre-wrap break-all bg-[var(--color-editor-bg)] p-3 font-mono leading-relaxed text-[var(--color-text)]">
        <code>{code}</code>
      </pre>
    </div>
  )
}

// ── 思考过程 ────────────────────────────────────────────────

function ThinkingBlock({ content, streaming }: { content: string; streaming?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const text = content.trim()
  if (!text && !streaming) return null

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-[var(--color-border)] bg-[rgba(var(--accent-rgb,99,102,241),0.03)]">
      <button
        type="button"
        onClick={() => setExpanded(value => !value)}
        className="ui-label flex w-full items-center gap-1.5 rounded-xl px-3 py-1.5 text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-hover)]"
      >
        <Brain size={13} className="text-[var(--color-accent)] opacity-70" />
        <span className="font-medium text-[var(--color-text-secondary)]">{streaming ? '正在思考…' : '思考过程'}</span>
        {streaming && (
          <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-[var(--color-accent)] [animation:tool-pulse_1.2s_ease-in-out_infinite]" />
        )}
        <ChevronRight
          size={12}
          className={`ml-auto transition-transform duration-200 ${expanded ? 'rotate-90' : ''}`}
        />
      </button>

      {expanded && (
        <div className="ui-label max-h-[300px] overflow-y-auto whitespace-pre-wrap break-words border-t border-[var(--color-border)] px-3 pb-2 leading-relaxed text-[var(--color-text-muted)]">
          {text}
        </div>
      )}
    </div>
  )
}

// ── 表格 ────────────────────────────────────────────────────

const splitRow = (line: string) =>
  line
    .split('|')
    .slice(1, -1)
    .map(cell => cell.trim())

/** 表头格：次重字号、不换行，行内强调与正文格走同一套渲染 */
function HeaderCell({ text }: { text: string }) {
  return (
    <th className="whitespace-nowrap border-b border-[var(--color-border)] px-3 py-1.5 text-left font-semibold text-[var(--color-text)]">
      {renderInline(text)}
    </th>
  )
}

/** 正文格：次色文字，单元格内容只做行内解析 */
function BodyCell({ text }: { text: string }) {
  return <td className="px-3 py-1.5 text-[var(--color-text-secondary)]">{renderInline(text)}</td>
}

/** 表体行：末行不画分隔线，其余行 hover 提亮 */
function TableBody({ rows }: { rows: string[][] }) {
  return (
    <tbody>
      {rows.map((row, rowIndex) => (
        <tr
          key={rowIndex}
          className={`transition-colors hover:bg-[var(--color-hover)] ${
            rowIndex < rows.length - 1 ? 'border-b border-[var(--color-border)]' : ''
          }`}
        >
          {row.map((cell, column) => (
            <BodyCell key={column} text={cell} />
          ))}
        </tr>
      ))}
    </tbody>
  )
}

function Table({ lines }: { lines: string[] }) {
  if (lines.length < 2) return <p className="my-0.5 leading-relaxed">{lines.join('\n')}</p>

  const header = splitRow(lines[0])
  // 第二行是 |---| 分隔线时跳过；有的模型会省略它
  const firstBody = lines[1].includes('---') ? 2 : 1
  const rows = lines.slice(firstBody).map(splitRow)

  return (
    <div className="my-2 overflow-x-auto rounded-xl border border-[var(--color-border)]">
      <table className="ui-label w-full border-collapse">
        <thead>
          <tr className="bg-[var(--color-hover)]">
            {header.map((cell, column) => (
              <HeaderCell key={column} text={cell} />
            ))}
          </tr>
        </thead>
        <TableBody rows={rows} />
      </table>
    </div>
  )
}
