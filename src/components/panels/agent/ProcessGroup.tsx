/**
 * 一轮助手回复的「过程总组」。
 *
 * 用户要的结构是三层套娃：
 *   1. 总组头：运行中是一行动态状态，例如 `正在处理 · 读取 第3章.md`；
 *      不报步数，状态随当前动作实时替换。结束后只留 `已处理`。
 *   2. 点总组头 → 展开全部过程行（思考、技能、网页、读写、命令…依次排列）。
 *   3. 点某一行 → 再看这一行的输入 / 输出 / 错误。
 *
 * 关键约束：
 *   · 运行中总组**不展开**，只留一行；当前动作实时替换这行文案。
 *   · 结束后总组**默认收起**；用户点开才看过程。
 *   · 失败 / 等确认不能藏：失败在总组头报红字计数；
 *     等确认时总组自动打开，否则确认按钮根本点不到。
 *   · 正文回答不进总组——这里只装过程，不装答案。
 *
 * 图标只用项目已有的 lucide-react，按工具类别给等价语义；
 * 不复制任何外部项目的 SVG 路径，也不引入外部 UI 依赖。
 */
import { memo, useEffect, useRef, useState } from 'react'
import { Brain, ChevronRight } from 'lucide-react'
import type { ToolCallInfo } from '../../../services/agent/tool-registry'
import LoadingDots from './LoadingDots'
import ToolCallBlock from './ToolCallBlock'
import { countFailed, stepAction } from './tool-labels'
import {
  forgetExpanded,
  getExpanded,
  getGroupExpanded,
  setExpandedInMap,
  setGroupExpanded,
} from './tool-expanded-state'

export type ProcessStep =
  | { kind: 'think'; id: string; text: string; streaming: boolean }
  | { kind: 'tool'; id: string; toolCall: ToolCallInfo }

interface Props {
  /** 一条 assistant 消息一个总组；用消息 id 做稳定 key */
  groupId: string
  steps: ProcessStep[]
  /** 这一轮是否还在流式运行 */
  running: boolean
}

function toolCallsOf(steps: ProcessStep[]): ToolCallInfo[] {
  return steps.flatMap(s => (s.kind === 'tool' ? [s.toolCall] : []))
}

function ThinkRow({ step }: { step: Extract<ProcessStep, { kind: 'think' }> }) {
  const [, forceRender] = useState(0)
  const open = getExpanded(step.id)

  const toggle = () => {
    setExpandedInMap(step.id, !open)
    forceRender(n => n + 1)
  }

  return (
    <div>
      <div className={`step-row is-think${step.streaming ? ' is-running' : ' is-done'}`} onClick={toggle}>
        <Brain
          size={13}
          strokeWidth={1.8}
          aria-hidden="true"
          className={`step-icon${step.streaming ? ' is-accent' : ''}`}
        />
        <span className="step-action">{step.streaming ? '思考中' : '思考'}</span>
        <ChevronRight
          size={11}
          strokeWidth={1.8}
          aria-hidden="true"
          className={`step-row-chevron${open ? ' is-open' : ''}`}
        />
      </div>
      {open && (
        <div className="step-detail" data-kind="think">
          <div className="step-detail-row">
            <span className="step-detail-text">{step.text}</span>
          </div>
        </div>
      )}
    </div>
  )
}

function ProcessGroup({ groupId, steps, running }: Props) {
  const [, forceRender] = useState(0)

  const calls = toolCallsOf(steps)
  const failed = countFailed(calls)
  const waiting = calls.some(t => t.status === 'waiting_confirm')
  const closed = !running

  // 运行中永远收起；结束后默认也收起，只有用户点过「展开」才打开。
  // 等确认是例外：必须自动打开，否则按钮和参数都看不见。
  // 中断 / 失败也允许展开：它们同样是过程的一部分，不能因为没“全部完成”就锁死。
  const expanded = waiting || (closed && getGroupExpanded(groupId) === true)

  const active = calls.slice().reverse().find(t => t.status === 'running' || t.status === 'waiting_confirm')
  const last = steps[steps.length - 1]
  const currentAction = active
    ? (active.progressLabel?.trim() || stepAction(active.toolName, active.arguments, active.source))
    : last && last.kind === 'think'
      ? (last.streaming ? '思考中' : undefined)
      : last
        ? stepAction(last.toolCall.toolName, last.toolCall.arguments, last.toolCall.source)
        : undefined

  const summary = running
    ? currentAction
      ? (currentAction.startsWith('正在') ? currentAction : `正在处理 · ${currentAction}`)
      : '正在处理'
    : '已处理'

  // 总头文案切换：旧文案淡出、新文案淡入，沿用原步骤区的 160ms 交叉。
  const prevSummary = useRef(summary)
  const [leaving, setLeaving] = useState<{ text: string; id: number } | null>(null)
  useEffect(() => {
    const prev = prevSummary.current
    if (prev === summary) return
    prevSummary.current = summary
    setLeaving({ text: prev, id: Date.now() })
    const t = setTimeout(() => setLeaving(null), 160)
    return () => clearTimeout(t)
  }, [summary])

  if (steps.length === 0) return null

  const toggle = () => {
    if (!closed) return
    const next = !expanded
    setGroupExpanded(groupId, next)
    if (!next) forgetExpanded(steps.map(s => s.id))
    forceRender(n => n + 1)
  }

  return (
    <div className={`step-group${running ? ' is-running' : ' is-done'}`}>
      <div
        className={`step-group-summary${running ? ' is-running' : ' is-done'}${expanded ? ' is-open' : ''}`}
        onClick={closed ? toggle : undefined}
        onKeyDown={closed
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                toggle()
              }
            }
          : undefined}
        role={closed ? 'button' : 'status'}
        tabIndex={closed ? 0 : undefined}
        aria-expanded={closed ? expanded : undefined}
        aria-live={running ? 'polite' : undefined}
        title={
          closed
            ? (expanded ? '收起过程' : '展开过程')
            : currentAction ? `正在处理：${currentAction}` : '正在处理'
        }
      >
        {running
          ? <LoadingDots />
          : <ChevronRight
              size={12}
              strokeWidth={1.8}
              aria-hidden="true"
              className={`step-group-chevron${expanded ? ' is-open' : ''}`}
            />}
        <span className="step-group-textWrap">
          {leaving && (
            <span key={`out-${leaving.id}`} className="step-group-text is-leaving" aria-hidden="true">
              {leaving.text}
            </span>
          )}
          <span key={summary} className={`step-group-text${leaving ? ' is-entering' : ''}`}>{summary}</span>
        </span>
        {closed && failed > 0 && <span className="step-group-failed">· {failed} 失败</span>}
      </div>

      {expanded && (
        <div className="step-list">
          {steps.map(step => (
            step.kind === 'think'
              ? <ThinkRow key={step.id} step={step} />
              : <ToolCallBlock key={step.id} toolCall={step.toolCall} />
          ))}
        </div>
      )}
    </div>
  )
}

export default memo(ProcessGroup)
