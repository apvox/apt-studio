/**
 * 单步行：时间轴上的一行 = 一个动作。点开看详情，再点收起。
 *
 * 行结构：5px 状态点 + 「动词 + 对象」动作短语（单行省略、title 给全量）
 * + 右侧异常状态字。**正常状态不显示任何耗时**（秒数已从产品里删掉）。
 * 对象若是路径 / 命令 / 域名，用等宽字体——这样"读取 第3章.md"里的
 * 文件名一眼是路径，动作短语不会整行看起来都像正文。
 *
 * 状态字只有两种：`失败`（红）、`等你确认`（强调）。完成与进行中都不写字，
 * 状态点已经把状态说清楚了。
 *
 * 详情：动作文字下方缩进一块等宽文本（命令 / 输入 / 输出 / 结果 / 错误），
 * **默认只显示 8 行预览**，超出给一句「还有 N 行」，点了才摊开全文。
 * 失败行默认展开：出错的那一步应该一眼看到原因。
 *
 * 展开态走模块级账本；组件 memo；收起时详情不渲染；不挂定时器。
 */
import { memo, useState } from 'react'
import {
  Bot,
  ChevronRight,
  FileText,
  Globe,
  ListChecks,
  Search,
  Sparkles,
  SquarePen,
  Terminal,
  Wrench,
} from 'lucide-react'
import type { ToolCallInfo } from '../../../services/agent/tool-registry'
import {
  stepStatus,
  stepAction,
  stepActionParts,
  stepCategory,
  stepDetails,
  failureLine,
  previewLines,
} from './tool-labels'
import {
  getExpanded, setExpandedInMap, getFullExpanded, setFullExpanded,
} from './tool-expanded-state'
import { useAgentStore } from '../../../stores/agent-store'

interface Props {
  toolCall: ToolCallInfo
}

/** memo 比较：未改动的调用保留原对象引用，逐字段比即可；arguments 比引用不深比（整章正文级参数） */
function sameCall(prev: Props, next: Props): boolean {
  const a = prev.toolCall
  const b = next.toolCall
  return a.id === b.id
    && a.status === b.status
    && a.toolName === b.toolName
    && a.arguments === b.arguments
    && a.result === b.result
    && a.error === b.error
    && a.progressLabel === b.progressLabel
    && a.progressOutput === b.progressOutput
    && a.source === b.source
}

const PREVIEW_LINES = 8

/**
 * 步骤类型图标。
 *
 * 只借用「语义」：技能=星芒，网页=地球/放大镜，读=文件，检索=放大镜，
 * 写=笔，命令=终端，清单=勾选表，子任务=机器人，其他=扳手。
 * 全部来自项目已有 lucide-react，不复制外部项目的 SVG 路径。
 */
function ToolTypeIcon({
  toolName,
  source,
  className,
}: {
  toolName: string
  source?: string
  className: string
}) {
  const { kind } = stepCategory(toolName, source)
  const props = { size: 13, strokeWidth: 1.8, className, 'aria-hidden': true as const }

  if (kind === 'skill') return <Sparkles {...props} />
  if (kind === 'web') {
    return /search|query|websearch|web_search/i.test(toolName)
      ? <Search {...props} />
      : <Globe {...props} />
  }
  if (kind === 'read') return <FileText {...props} />
  if (kind === 'search') return <Search {...props} />
  if (kind === 'write') return <SquarePen {...props} />
  if (kind === 'command') return <Terminal {...props} />
  if (kind === 'todo') return <ListChecks {...props} />
  if (kind === 'task') return <Bot {...props} />
  return <Wrench {...props} />
}

function ToolCallBlock({ toolCall }: Props) {
  const { id, toolName, arguments: args, status, result, error, source, progressOutput } = toolCall

  const meta = stepStatus(status)
  const isFailed = status === 'failed'
  const isInterrupted = status === 'interrupted'
  const needsConfirm = status === 'waiting_confirm'
  const rowClass = isFailed ? 'is-failed' : isInterrupted ? 'is-interrupted' : status === 'completed' ? 'is-done' : 'is-running'
  const { verb, object, mono } = stepActionParts(toolName, args, source)
  const sections = stepDetails({ toolName, arguments: args, result, error, progressOutput })

  // 真值都在模块账本；这个 useState 只为点按时触发一次重渲染。
  // 等确认必须展开（否则参数和按钮藏着），所以直接把这个状态算进 open，
  // 不用 effect 再写一次账本 —— 也避免 effect 里 setState 的级联渲染。
  const [, forceRender] = useState(0)
  const open = needsConfirm || (getExpanded(id) ?? isFailed)   // 失败行默认展开
  const fullOpen = getFullExpanded(id)

  const toggle = () => {
    // pending 阶段参数还没落定，详情是空的；等确认的行强制展开（要露按钮）
    if (status === 'pending' || needsConfirm) return
    setExpandedInMap(id, !open)
    forceRender(n => n + 1)
  }

  const statusWord = isFailed ? '失败' : isInterrupted ? '已中断' : needsConfirm ? '等你确认' : ''

  return (
    <>
      <div className={`step-row ${rowClass}`} onClick={toggle}>
        <ToolTypeIcon
          toolName={toolName}
          source={source}
          className={`step-icon${isFailed
            ? ' is-danger'
            : needsConfirm || status === 'running'
              ? ' is-accent'
              : ''}`}
        />
        <span className="step-action" title={stepAction(toolName, args, source)}>
          <span className="step-verb">{verb}</span>
          {object && (
            <span className={`step-object${mono ? ' is-mono' : ''}`}>{object}</span>
          )}
        </span>

        {statusWord && (
          <span
            className={`step-meta${isFailed ? ' is-failed' : ''}`}
            title={isFailed ? failureLine(error) : undefined}
          >
            {statusWord}
          </span>
        )}

        {needsConfirm && (
          <div className="step-confirm" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => useAgentStore.getState().resolveConfirmation(id, true)}
              className="step-confirm-btn is-primary"
            >
              确认
            </button>
            <button
              onClick={() => useAgentStore.getState().resolveConfirmation(id, false)}
              className="step-confirm-btn"
            >
              拒绝
            </button>
          </div>
        )}

        <span className="step-row-chevron-wrap" aria-hidden="true">
          <ChevronRight
            size={11}
            strokeWidth={1.8}
            className={`step-row-chevron${open ? ' is-open' : ''}`}
          />
        </span>

        <span className="sr-only">{meta.label}</span>
      </div>

      {open && status !== 'pending' && sections.length > 0 && (
        sections.map((s, i) => {
          const shown = fullOpen ? { text: s.text, hidden: 0 } : previewLines(s.text, PREVIEW_LINES)
          return (
            <div className="step-detail" key={i} data-kind={s.kind === 'error' ? 'error' : undefined}>
              <div className="step-detail-row">
                <span className="step-detail-label">{s.label}</span>
                <span className="step-detail-text">{shown.text}</span>
              </div>
              {shown.hidden > 0 && (
                <button
                  className="step-detail-more"
                  onClick={(e) => {
                    e.stopPropagation()
                    setFullExpanded(id, true)
                    forceRender(n => n + 1)
                  }}
                >
                  还有 {shown.hidden} 行
                </button>
              )}
            </div>
          )
        })
      )}
    </>
  )
}

export default memo(ToolCallBlock, sameCall)
