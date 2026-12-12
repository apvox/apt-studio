/**
 * CompactionItem — 上下文压缩条目
 *
 * 结构约定：它和工具行 / 思考行是**同一套行结构**，只是图标位上叠了两个图标，靠 hover 切换：
 *   ┌ [图标位]  ┬ 标题 ┬ · ┬ 摘要 ────────────┐
 *   │ context   │      │   │                   │   hover 时 context 图标 → 展开箭头
 *   └───────────┴──────┴───┴───────────────────┘
 *   展开后：正文左缩进 22px，标题栏 sticky 在顶部
 *
 * 文案状态：标题「上下文压缩」；摘要按状态区分——进行中 / 已完成 / 不可用，可展开时给出展开提示。
 *
 * 触发时机：上下文占用 ≥85% 时自动 POST /session/{id}/summarize
 * （见 hooks/useAutoCompact），条目就在对话流里显示这次压缩。
 */
import { useState } from 'react'
import { Layers, ChevronRight, ChevronDown, Loader2 } from 'lucide-react'

interface CompactionInfo {
  /** 进行中还是已完成；interrupted = 压缩跑到一半应用重启了 */
  status: 'running' | 'completed' | 'unavailable' | 'interrupted'
  /** 压缩后的总结正文（完成后才有） */
  summary?: string
  /** 压缩前的 token 量 / 压缩后的，用来显示"省了多少" */
  beforeTokens?: number
  afterTokens?: number
}

function compact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K'
  return String(n)
}

/** 摘要文字：按 running / interrupted / unavailable / completed 四种状态取文案 */
function summaryOf(info: CompactionInfo): string {
  if (info.status === 'running') return '正在压缩上下文…'
  if (info.status === 'interrupted') return '压缩被中断'
  if (info.status === 'unavailable') return '无法压缩'
  const parts: string[] = ['已完成']
  if (info.beforeTokens && info.afterTokens) {
    parts.push(`${compact(info.beforeTokens)} → ${compact(info.afterTokens)} tokens`)
  } else if (info.afterTokens) {
    parts.push(`${compact(info.afterTokens)} tokens`)
  }
  return parts.join(' · ')
}

export default function CompactionItem({ info }: { info: CompactionInfo }) {
  const [expanded, setExpanded] = useState(false)
  const running = info.status === 'running'
  // 只有真的拿到了总结正文才可展开（不可用时没有可看的内容）
  const expandable = !!info.summary

  return (
    <div className="compaction-row">
      <button
        type="button"
        className="compaction-button"
        disabled={!expandable}
        aria-expanded={expandable ? expanded : undefined}
        onClick={() => expandable && setExpanded(v => !v)}
        title={expandable ? '点击查看压缩后的总结' : summaryOf(info)}
      >
        <span className="compaction-leading" aria-hidden="true">
          {/* 两个图标叠在同一格：默认显示"分层"图标，hover 换成展开箭头。
              运行中则显示旋转的加载环（那两种状态不该被 hover 掩盖）。 */}
          {running ? (
            <Loader2 size={14} strokeWidth={1.6} className="compaction-spin" />
          ) : (
            <>
              <span className="compaction-context-icon"><Layers size={14} strokeWidth={1.6} /></span>
              {expandable && (
                <span className="compaction-disclosure-icon">
                  {expanded ? <ChevronDown size={14} strokeWidth={1.6} /> : <ChevronRight size={14} strokeWidth={1.6} />}
                </span>
              )}
            </>
          )}
        </span>

        <span className="compaction-title">上下文压缩</span>
        <span className="compaction-sep" aria-hidden="true" />
        <span className="compaction-summary">{summaryOf(info)}</span>
      </button>

      {expanded && info.summary && (
        <div className="compaction-body">{info.summary}</div>
      )}
    </div>
  )
}
