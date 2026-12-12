import { useEffect, useState } from 'react'
import { useLLMStore } from '../../stores/llm-store'
import { useProjectStore } from '../../stores/project-store'
import AgentHeader from './agent/AgentHeader'
import AgentConversation from './agent/AgentConversation'
import { host } from '../../services/ipc-client'

/** 应用生命周期内是否已完整挂载过一次对话区：只有第一次需要让出首帧 */
let agentPanelWarmed = false

/**
 * AI Agent 面板（双栏布局）
 * - 左侧：会话历史侧栏（常驻，可切换会话，灵活管理历史）
 * - 右侧：当前对话（AgentConversation）
 */
export default function AIPanel() {
  // 面板挂载时按需把 LLM 配置加载进 store，避免首次调用时为空
  const load = useLLMStore(s => s.load)

  /**
   * 首次打开先让出首帧：主页 → 工作台的整页揭示正在跑，这时候同步挂载整条会话
   * （几十条消息 + 步骤区 + Markdown）会把这一帧卡住。
   * 先画面板骨架，等浏览器空闲（最多 250ms）再挂对话区；之后整个应用生命周期内
   * 都直接挂——重开面板不该再看一次骨架。
   */
  const [warm, setWarm] = useState(agentPanelWarmed)
  useEffect(() => {
    if (warm) return
    type IdleWindow = Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    const w = window as IdleWindow
    let cancelled = false
    let idleId = 0
    const finish = () => {
      if (cancelled) return
      agentPanelWarmed = true
      setWarm(true)
    }
    const rafId = requestAnimationFrame(() => {
      idleId = typeof w.requestIdleCallback === 'function'
        ? w.requestIdleCallback!(finish, { timeout: 250 })
        : window.setTimeout(finish, 60)
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(rafId)
      if (typeof w.requestIdleCallback === 'function') w.cancelIdleCallback?.(idleId)
      else window.clearTimeout(idleId)
    }
  }, [warm])

  /**
   * 面板挂载 = 正赶上「主页 → 工作台」的整页揭示。
   * 引擎启动（主进程 spawn）与模型配置读取都往后挪到空闲时：
   * 它们不是界面的一部分，先让编辑区和面板画出来，再去做这两件慢事。
   * 用户在这个空档里点发送也没关系——提交时会按需再等一次引擎就绪。
   */
  useEffect(() => {
    type IdleWindow = Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    const w = window as IdleWindow
    let cancelled = false
    const run = () => {
      if (cancelled) return
      if (!useLLMStore.getState().loaded) load()
      const project = useProjectStore.getState().currentProject
      if (project) void host.invoke('wuqiao:start', project.path).catch(() => {})
    }
    const id = typeof w.requestIdleCallback === 'function'
      ? w.requestIdleCallback!(run, { timeout: 900 })
      : window.setTimeout(run, 200)
    return () => {
      cancelled = true
      if (typeof w.requestIdleCallback === 'function') w.cancelIdleCallback!(id)
      else window.clearTimeout(id)
    }
  }, [load])

  return (
    <div
      /* 加 `wuqiao-fixed-scale` —— **右侧边栏不跟随 --ui-scale**。
         为什么加在这里而不是只加在 `App.tsx` 的 `<Panel>` 上：
         `react-resizable-panels` 会 **主动把 id 从 DOM 上删掉**
         （`c.removeAttribute("id")`），而我**没能确认它是否透传 className**。
         → 加在**我自己控制的根元素**上是唯一稳的写法。 */
      className="wuqiao-fixed-scale w-full h-full min-w-0 min-h-0 flex flex-col overflow-hidden no-select"
      /* 标题栏分段要量这一列的左边界。别用 `#ai-panel`（库会删 id）、
         也别用 `.wuqiao-fixed-scale`（左栏的 FadingPanel 也带这个 class，
         先命中的会是侧栏，量出来接近整窗宽）。 */
      data-wq-col="agent"
      style={{
        backgroundColor: 'var(--color-sidebar)',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      {/* 顶部工具栏（含收起按钮）——页签条已删：右栏只剩对话一个视图，
          两个页签里有一个是"体检列表"并且默认看不见，纯属多一层 */}
      <AgentHeader />

      {/* V60: 单栏对话区（历史栏是独立面板，由 App 层渲染在 Agent 左侧） */}
      {warm ? (
        <div className="flex-1 min-w-0 min-h-0 overflow-hidden" style={{ backgroundColor: 'var(--color-editor-bg)' }}>
          <AgentConversation />
        </div>
      ) : (
        /* 首帧骨架：只是几条淡线，不写"正在加载"——它存在的时间应当短到没人会去读字 */
        <div className="agent-warmup" aria-hidden="true" style={{ backgroundColor: 'var(--color-editor-bg)' }}>
          <div className="agent-warmup-line" style={{ width: '46%' }} />
          <div className="agent-warmup-line" style={{ width: '72%' }} />
          <div className="agent-warmup-line" style={{ width: '58%' }} />
          <div className="agent-warmup-line agent-warmup-line--right" style={{ width: '42%' }} />
          <div className="agent-warmup-line agent-warmup-line--right" style={{ width: '30%' }} />
        </div>
      )}
    </div>
  )
}
