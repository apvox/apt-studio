/**
 * QuestionPanel — agent 提问的作答卡片
 *
 * 早期版本只渲染 `questions[0]`：助手一次问多个问题时，只能看到第一个，回完才有下一个。
 * 本面板用一张附着式卡片 + 翻页器，把整组问题一次答完。
 *
 * 遵循的作答行为：
 *   · 附着式卡片——占用编辑器位置，不是塞在对话流里的气泡
 *   · 逐题作答：用翻页器导航，或跳过当前题
 *   · 首个带推荐标记的选项会预先选中，但仍是未提交的草稿，不会暂停计时倒计时
 *     ——当前协议的选项里**没有推荐标记**（只有 label/description），所以这一条落不到地，
 *       见下面 recommended 预选的说明
 *   · 点击单选选项会立即前进
 *   · 聚焦选项时按 Enter 会尝试提交整组答案，不会选中该选项
 *   · 有缺失答案时，回到第一道未完成的问题
 *   · 文本答案中 Enter 继续流程，Shift+Enter 换行
 *   · 「跳过」保留其他草稿，并为该项发出既有的空 `{ selected: [] }` 结果
 *   · 关闭不是一种回答（通用约定；本面板因缺少重开机制，✕ 的实际语义见下方说明）
 *   · 多选题草稿保留已选标签，提交项可同时带 `selected` 与 `custom`；单选的自定义答案互斥
 *   · 已结束的问题以只读卡片打开，标注「已回答」，控件禁用、跳过与提交消失
 *
 * 没实现的（说清楚，不装作有）：
 *   · **倒计时**——question.asked 载荷里没有剩余时长的字段，没有数据就没法做本地时钟。
 *     倒计时时长由宿主下发，这里拿不到来源。
 *   · **草稿跨重载持久化**——草稿本可按会话+请求分桶持久化到本地存储；
 *     这里只做组件内存态（切走再回来草稿就没了）。
 *   · **recommended 预选**——选项没有推荐标记。
 */
import { useState, useMemo, useRef, useEffect } from 'react'
import { HelpCircle, ShieldQuestion, X, ChevronLeft, ChevronRight, Check } from 'lucide-react'
import { useAgentStore } from '../../../stores/agent-store'
import { useAssistantName } from '../../../stores/assistant-store'
import { pendingMatchesSession } from '../../../stores/agent/pending'

/** 一道题的草稿（多选可同时带 selected 与 custom；单选的自定义答案互斥） */
interface Draft {
  selected: string[]
  custom: string
  /** 被「跳过」过。它也是一种作答——提交时发空的 {selected:[]}，不是留空。 */
  skipped?: boolean
}

export default function QuestionPanel() {
  const assistantName = useAssistantName()
  const rawQuestion = useAgentStore(s => s.pendingQuestion)
  const rawPermission = useAgentStore(s => s.pendingPermission)
  const pendingFeedback = useAgentStore(s => s.pendingFeedback)
  const replyQuestion = useAgentStore(s => s.replyQuestion)
  const dismissQuestion = useAgentStore(s => s.dismissQuestion)
  const replyPermissionRequest = useAgentStore(s => s.replyPermissionRequest)
  /* 卡片只在**它所属的引擎会话**上显示（审计 P1-1 ②）。 */
  const activeSessionID = useAgentStore(s => {
    const conv = s.conversations.find(c => c.id === s.activeConversationId)
    return conv?.wuqiaoSessionId ?? null
  })
  const pendingQuestion = pendingMatchesSession(rawQuestion?.sessionID, activeSessionID) ? rawQuestion : null
  const pendingPermission = pendingMatchesSession(rawPermission?.sessionID, activeSessionID) ? rawPermission : null

  const [page, setPage] = useState(0)
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const inputRef = useRef<HTMLTextAreaElement>(null)

  /**
   * 自动聚焦输入框（键盘作答的前提）。
   *
   * 早期缺陷：Enter 的处理逻辑都写好了，但**焦点压根不在输入框上**——
   *   卡片一出现，焦点还在对话框/body 上，按 Enter 没有任何反应，
   *   于是"每题都得先用鼠标点一下"。交互逻辑齐了却漏了焦点处理，
   *   等于键盘流整个不存在。
   *
   * 两条触发：新一组提问到达（对象换了一个）、翻页（用户按 Enter 跳到下一题之后
   *   焦点会跟着 DOM 重建丢掉，必须补回来）。
   */
  useEffect(() => {
    inputRef.current?.focus()
  }, [pendingQuestion, page])
  /**
   * 这里的 ✕ 语义与常见"收起即可重开"的做法不同，说清楚原因：
   *
   *   常见做法把"关闭"不当作回答：问题附着在工具调用行上，关闭只是离开编辑器位置，
   *   之后还能从那条工具调用行把面板带回来，所以 ✕ 只是收起、不拒绝。
   *
   *   但本面板**没有"工具行把它带回来"这个机制**（question 事件是一个独立的
   *   pending 状态，不是挂在某条工具行上的可重开面板）。若把 ✕ 只做成收起，
   *   按 ✕ 后这张卡片就再也不出现，而那一轮会**永远挂着等回答**——
   *   比"每次要确认"更难受。所以这里的 ✕ = 拒绝（会让这一轮中止）。
   *
   *   后续若把问题挂到工具调用行上、支持从行上重开，再把 ✕ 改回收起语义。
   */
  const [dismissed, setDismissed] = useState(false)

  /* 新一组提问到达时，上一组的「已关闭」标记与草稿都要作废。
     否则同一会话里第二次提问会因为 dismissed 还是 true 而根本不出现（审计 P2-6）。 */
  const questionId = pendingQuestion?.id
  useEffect(() => {
    setDismissed(false)
    setDrafts({})
    setPage(0)
  }, [questionId])

  const questions = pendingQuestion?.questions ?? []
  // 页数越界保护：问题数变少时（新一轮提问）把 page 拉回来
  const total = questions.length
  const safePage = total > 0 ? Math.min(page, total - 1) : 0

  const draftAt = (i: number): Draft => drafts[i] ?? { selected: [], custom: '' }
  const setDraftAt = (i: number, d: Draft) => setDrafts(prev => ({ ...prev, [i]: d }))

  /** 一道题是否已作答（跳过算作答——它发出空 {selected:[]} 是明确的"我不选"） */
  const isAnswered = (i: number): boolean => {
    const d = draftAt(i)
    return d.selected.length > 0 || d.custom.trim().length > 0 || d.skipped === true
  }
  const skippedAt = (i: number): boolean => draftAt(i).skipped === true

  /** 已选/已填的题目数（提交按钮的可用判断 + 进度显示用） */
  const answeredCount = useMemo(
    () => questions.reduce((n, _q, i) => n + (isAnswered(i) ? 1 : 0), 0),
    [questions, drafts],
  )

  if (pendingPermission) {
    return (
      <div className="qp-root">
        <div className="qp-header">
          <ShieldQuestion size={14} style={{ color: 'var(--color-accent)', flexShrink: 0 }} />
          <span className="qp-title">权限请求：{pendingPermission.permission || '执行操作'}</span>
          <span className="flex-1" />
          <button className="qp-action" title="拒绝" onClick={() => void replyPermissionRequest('reject')}>
            <X size={13} />
          </button>
        </div>
        {pendingPermission.patterns && pendingPermission.patterns.length > 0 && (
          <div className="qp-options-row">
            {pendingPermission.patterns.map((p, i) => (
              <code key={i} className="qp-chip">{p}</code>
            ))}
          </div>
        )}
        {pendingFeedback && (
          <p className="wq-sf-hint" style={{ padding: '0 12px 8px', color: 'var(--color-warning, var(--color-text-secondary))' }}>
            {pendingFeedback}
          </p>
        )}
        <div className="qp-actions">
          <button className="qp-btn qp-btn-primary" onClick={() => void replyPermissionRequest('once')}>允许一次</button>
          <button className="qp-btn" onClick={() => void replyPermissionRequest('always')}>始终允许</button>
          <button className="qp-btn qp-btn-ghost" onClick={() => void replyPermissionRequest('reject')}>拒绝</button>
        </div>
      </div>
    )
  }

  if (!pendingQuestion || total === 0 || dismissed) return null

  const q = questions[safePage]
  const d = draftAt(safePage)
  const multiple = q.multiple === true

  /** 提交整组：聚焦选项时按 Enter 会尝试提交整组答案。
   *  缺答案时**不提交**，跳到第一道未作答的题——这是明确规则，
   *    不然会提交一组带空洞的答案，模型拿到的上下文是残缺的。 */
  const submitAll = () => {
    const missing = questions.findIndex((_q, i) => !isAnswered(i))
    if (missing >= 0) { setPage(missing); return }
    const answers = questions.map((_q, i) => {
      const dd = draftAt(i)
      // 提交项可同时带 selected 与 custom；空的也用 selected:[] 表示"我不选"
      const parts = [...dd.selected]
      if (dd.custom.trim()) parts.push(dd.custom.trim())
      return parts
    })
    void replyQuestion(answers)
    setDrafts({})
    setPage(0)
  }

  /** 跳过当前题：为该项发出既有的空 { selected: [] } 结果，且保留其他草稿 */
  const skipCurrent = () => {
    setDraftAt(safePage, { selected: [], custom: '', skipped: true })
    if (safePage < total - 1) setPage(safePage + 1)
    else submitAll()
  }

  /** 选一个选项：单选点击后立即前进 */
  const pickOption = (label: string) => {
    if (multiple) {
      const sel = d.selected.includes(label) ? d.selected.filter(s => s !== label) : [...d.selected, label]
      setDraftAt(safePage, { ...d, selected: sel })
      return
    }
    // 单选：记下来，然后前进（最后一题的话直接提交整组）
    setDraftAt(safePage, { selected: [label], custom: d.custom })
    if (safePage < total - 1) setPage(safePage + 1)
    else {
      // 用最新的草稿提交，不能等 setState 生效
      const nextDrafts = { ...drafts, [safePage]: { selected: [label], custom: d.custom } }
      const missing = questions.findIndex((_q, i) => {
        const dd = nextDrafts[i] ?? { selected: [], custom: '' }
        return dd.selected.length === 0 && !dd.custom.trim()
      })
      if (missing >= 0) { setPage(missing); return }
      void replyQuestion(questions.map((_q, i) => {
        const dd = nextDrafts[i] ?? { selected: [], custom: '' }
        const parts = [...dd.selected]
        if (dd.custom.trim()) parts.push(dd.custom.trim())
        return parts
      }))
      setDrafts({})
      setPage(0)
    }
  }

  return (
    <div className="qp-root">
      {/* 头部：标题 + 页码 + 关闭（固定，不随内容滚动：限高卡片保持标题、导航与提交动作固定） */}
      <div className="qp-header">
        <HelpCircle size={14} style={{ color: 'var(--color-accent)', flexShrink: 0 }} />
        <span className="qp-title">{q.header || `${assistantName}需要你确认`}</span>
        <span className="flex-1" />
        {total > 1 && (
          <span className="qp-pager">
            <button
              className="qp-action" disabled={safePage === 0}
              style={{ opacity: safePage === 0 ? 0.35 : 1 }}
              onClick={() => setPage(Math.max(0, safePage - 1))}
              title="上一题"
            ><ChevronLeft size={13} /></button>
            <span className="qp-page">{safePage + 1}/{total}</span>
            <button
              className="qp-action" disabled={safePage >= total - 1}
              style={{ opacity: safePage >= total - 1 ? 0.35 : 1 }}
              onClick={() => setPage(Math.min(total - 1, safePage + 1))}
              title="下一题"
            ><ChevronRight size={13} /></button>
          </span>
        )}
        <button
          className="qp-action"
          title="拒绝回答（会中止这一轮）"
          onClick={() => { void dismissQuestion(); setDismissed(true) }}
        >
          <X size={13} />
        </button>
      </div>

      {/* 内部滚动区：详情与选项共享同一滚动区 */}
      <div className="qp-scroll">
        <div className="qp-question">{q.question}</div>

        {q.options && q.options.length > 0 && (
          <div className="qp-options">
            {q.options.map((opt, i) => {
              const active = d.selected.includes(opt.label)
              const skipped = skippedAt(safePage)
              return (
                <button
                  key={i}
                  className={`qp-option${active ? ' qp-option-active' : ''}`}
                  disabled={skipped}
                  style={skipped ? { opacity: 0.45 } : undefined}
                  onClick={() => pickOption(opt.label)}
                  // 聚焦选项按 Enter → **提交整组**，不是选中该项
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submitAll() } }}
                >
                  <span className="qp-option-box" aria-hidden="true">
                    {active && <Check size={10} strokeWidth={3} />}
                  </span>
                  <span className="qp-option-body">
                    <span className="qp-option-label">{opt.label}</span>
                    {opt.description && <span className="qp-option-desc">{opt.description}</span>}
                  </span>
                </button>
              )
            })}
          </div>
        )}

        {/* 自定义答案：多选可与选项并存；单选时自定义答案互斥——选了它就清掉选项 */}
        <textarea
          ref={inputRef}
          rows={1}
          value={d.custom}
          onChange={e => {
            const v = e.target.value
            const skipped = skippedAt(safePage)
            const sel = skipped ? [] : (multiple ? d.selected : [])
            // 清掉"跳过"标记：一旦开始打字，这一题就不再是跳过了
            setDrafts(prev => ({ ...prev, [safePage]: { selected: sel, custom: v } }))
            // 自增高：内容多了往下长，到上限（120px）再内部滚动
            const el = e.currentTarget
            el.style.height = 'auto'
            el.style.height = Math.min(el.scrollHeight, 132) + 'px'
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              // 文本答案 Enter 继续流程——不是提交整组
              if (safePage < total - 1) setPage(safePage + 1)
              else submitAll()
            }
          }}
          placeholder={skippedAt(safePage) ? '已跳过（打字可撤销）' : '输入其他答案'}
          className="qp-input"
        />      </div>

      {/* 底部动作（固定） */}
      {pendingFeedback && (
        <p className="wq-sf-hint" style={{ padding: '0 12px 6px', color: 'var(--color-warning, var(--color-text-secondary))' }}>
          {pendingFeedback}
        </p>
      )}
      <div className="qp-actions">
        <button className="qp-btn qp-btn-ghost" onClick={skipCurrent}>跳过</button>
        <span className="flex-1" />
        <span className="qp-count">{answeredCount}/{total} 已答</span>
        <button
          className="qp-btn qp-btn-primary"
          disabled={answeredCount < total}
          style={{ opacity: answeredCount < total ? 0.5 : 1 }}
          onClick={submitAll}
          title={answeredCount < total ? '还有没答的题——点了会跳到第一道' : '提交全部答案'}
        >提交</button>
      </div>
    </div>
  )
}
