import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen } from 'lucide-react'
import { useAgentStore } from '../../../stores/agent-store'
import AgentMessage from './AgentMessage'
import QuestionPanel from './QuestionPanel'
import AgentInputBox from './AgentInputBox'
import Lightbox from './Lightbox'
import { bindLightbox, type LightboxTarget } from './lightbox-controller'
import TurnRail from './TurnRail'
import CompactionItem from './CompactionItem'
import { computeActiveTurn as resolveActiveTurn, turnAnchorId } from './conversation-turn'
import { SteerPendingBubbles, BackToBottomButton } from './conversation-parts'

/**
 * 对话区外壳：按当前会话是否已有消息分流到两种布局。
 * 没有消息时呈现居中的欢迎页；有消息时换成纵向消息流，输入区钉在底部。
 */
export default function AgentConversation() {
  /* 只订阅「当前会话对象」本身，不订阅整个 store。
   *   整店订阅时任何 state 变动（todos / pendingQuestion / 工具计时）都会重渲染整棵消息树；
   *   流式期间更是每 80ms 一次。find 返回的是 state 里那个对象引用，内容没变时引用不变 → 不重渲染。 */
  const activeConv = useAgentStore(s => s.conversations.find(c => c.id === s.activeConversationId))

  // 历史功能在左侧 AgentHistorySidebar（showHistory 开关只控制左侧栏），此处不渲染覆盖式历史面板

  // 先把"有没有消息"收成一个布尔值，外壳只按它挑布局，不再写两段早退
  const hasMessages = !!activeConv && activeConv.messages.length > 0
  return hasMessages ? <ActiveConversation /> : <EmptyState />
}

// 会话为空时的落地页

function EmptyState() {

  // 这里不放「当前书」那一行（点它打开项目文件夹）。
  //   机制问题：那一行 gate 在 `project?.name` 上，切换对话后 project 没了整行就消失；
  //   onClick 里还有一句 `if (!p) return` —— path 缺失时点了什么都不发生（死键）。
  //   别再加回来：需求是"太鸡肋"，不是"换个位置"。
  //     真要恢复"打开项目文件夹"的能力，得先解决上面那两个机制问题
  //     （行不能随对话消失 + path 必须有效），否则加回哪都是同一个坑。

  return (
    <div className="hero-shell">
      <div className="hero-stack">

        {/* 大标题：
              · 图标用 BookOpen（软件自己的标记），不用编辑区那支钢笔
              · 标题直接用软件名「无巧」，不用问候语 */}
        <div className="hero-headline">
          <span className="hero-mark-hitbox" aria-hidden="true">
            {/* 标记是本打开的书。保留它的 transform-origin: 50% 60% + 悬停摆动动画。 */}
            {/* logo 尺寸 34px。
                  ⚠️ 在注释里引用注释结束符要拆开写，否则注释提前闭合、
                    后面全变成 JSX 文本，tsc 报一串 JSX 标签未闭合。 */}
            <BookOpen size={34} strokeWidth={2.1} className="hero-mark" />
          </span>
          <span className="hero-title-group">无巧</span>
        </div>

        <div className="hero-body">
          {/* 输入框 */}
          <AgentInputBox />
        </div>

      </div>
    </div>
  )
}

// 已有消息的对话流

/** 距底部不足这个像素数，仍视为贴在最新内容上 */
const BOTTOM_TOLERANCE_PX = 60

/**
 * 消息流的跟随滚动：把滚动容器 ref、贴底状态、贴底判定与回到底部动作收拢到一处。
 * 组件主体只保留渲染与轮次高亮，不再直接摆弄 ref 和布尔状态，
 * 贴底判定和回底这两处共用同一套容器引用，后续调阈值或换滚动方式只改这里。
 */
function useFollowScroll() {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [isAtBottom, setIsAtBottom] = useState(true)

  const refreshBottomState = useCallback(() => {
    const node = scrollRef.current
    if (!node) return
    const gapToEnd = node.scrollHeight - node.scrollTop - node.clientHeight
    setIsAtBottom(gapToEnd <= BOTTOM_TOLERANCE_PX)
  }, [])

  /** 首次挂载的那次定位必须瞬移：否则打开长会话会从顶部一路「滑」到底，
   *  既是几十上百帧的滚动动画，也让人误以为面板在加载。 */
  const firstPaintRef = useRef(true)

  const jumpToEnd = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const node = scrollRef.current
    if (!node) return
    node.scrollTo({ top: node.scrollHeight, behavior })
  }, [])

  return { scrollRef, isAtBottom, refreshBottomState, jumpToEnd, firstPaintRef }
}

function ActiveConversation() {
  const activeConv = useAgentStore(s => s.conversations.find(c => c.id === s.activeConversationId))
  const generating = useAgentStore(s => s.generating)
  const { scrollRef, isAtBottom, refreshBottomState, jumpToEnd, firstPaintRef } = useFollowScroll()
  /** 量输入区真实高度用的两个 ref（见下面 --composer-height 那段注释） */
  const rootRef = useRef<HTMLDivElement>(null)
  /** 灯箱目标 —— 由模块级控制器 openLightbox 驱动（见 lightbox-controller.ts） */
  const [lightboxTarget, setLightboxTarget] = useState<LightboxTarget | null>(null)
  const composerRef = useRef<HTMLDivElement>(null)

  // 切会话也是一次「从顶部开始」：复位首次定位标记，别把旧会话的滚动位置带过来。
  const convIdRef = useRef(activeConv?.id)
  useEffect(() => {
    if (convIdRef.current === activeConv?.id) return
    convIdRef.current = activeConv?.id
    firstPaintRef.current = true
  }, [activeConv?.id, firstPaintRef])

  // 仍贴在底部时，新消息到达或生成状态一变，就把视图拉到最新一条。
  //   流式期间用瞬时定位：每 80ms 起一次 smooth 滚动，等于让合成器一直重启动画；
  //   首次挂载同理（见 firstPaintRef）。
  useEffect(() => {
    if (!isAtBottom) return
    jumpToEnd(firstPaintRef.current || generating ? 'auto' : 'smooth')
    firstPaintRef.current = false
  }, [activeConv?.messages, generating, isAtBottom, jumpToEnd, firstPaintRef])

  // 当前视口里最靠上的那一轮 —— 导轨用它高亮"你现在看的是第几轮"。
  //   用**逐轮量元素位置**而不是"滚动百分比 × 轮数"：轮次长短差别很大时
  //   （一条短问答 vs 一个跑了二十步的长任务）百分比映射会跳错。
  const [activeTurn, setActiveTurn] = useState<number | undefined>(undefined)
  const computeActiveTurn = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const userMsgs = activeConv?.messages.filter(m => m.role === 'user') || []
    setActiveTurn(resolveActiveTurn(el, userMsgs.map(m => m.id)))
  }, [activeConv])

  const handleScroll = () => {
    computeActiveTurn()
    refreshBottomState()
  }

  /**
   * 量输入区真实高度 → 写进 --composer-height（见输入区那段注释）。
   *
   * 用 ResizeObserver 而不是在 render 里读 offsetHeight：输入区高度**随内容变**
   * （任务面板 / 排队条出现时会明显变高），render 里读会读到旧值还会引发循环。
   * 只在变化时写一次 CSS 变量。
   *
   * 写在 rootRef 上 —— 导轨是 root 的子孙，var() 靠继承拿。
   * 拿不到就**不写**（var(--composer-height, 152px) 的兜底值还在），
   *    不编一个数字进去。
   */
  useEffect(() => {
    const root = rootRef.current
    const composer = composerRef.current
    if (!root || !composer) return
    const apply = () => {
      const h = composer.getBoundingClientRect().height
      if (h > 0) root.style.setProperty('--composer-height', h + 'px')
    }
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(composer)
    return () => ro.disconnect()
  }, [])

  /** 绑定灯箱（**唯一的一处**，见 lightbox-controller.ts 的说明） */
  useEffect(() => bindLightbox(setLightboxTarget), [])

  useEffect(() => { computeActiveTurn() }, [computeActiveTurn])
  if (!activeConv) return null

  // 轮次导航条：给每条消息挂 id，导轨才能 scrollIntoView 定位。
  //   一条 user 消息 = 一轮（一问一答）。
  const busyTurn = (() => {
    // 正在生成的那一轮 = 最后一条 assistant 消息属于第几轮
    const msgs = activeConv.messages.filter(m => m.role !== 'system')
    const lastAssistantIdx = msgs.map(m => m.role).lastIndexOf('assistant')
    if (lastAssistantIdx < 0 || !msgs[lastAssistantIdx].streaming) return undefined
    return msgs.slice(0, lastAssistantIdx + 1).filter(m => m.role === 'user').length
  })()

  return (
    <div className="flex flex-col h-full min-w-0 min-h-0 relative" ref={rootRef}>
      {/* 消息列表滚动区 */}
      {/* 右侧留出轮次导轨的横向避让。
          根因：导轨固定在 `right: 12px`、宽 28px，占住右边 12~40px；
          而这里的 `px-4` 只留了 16px，用户气泡是右对齐的 → 两者直接重叠。
          加宽面板治不了这个病（气泡和导轨一起变宽）。

          避让用固定值 = 导轨宽 28 + right 12 + 呼吸 8 = 48px。
          左侧保持 16px（导轨只在右边，左边不需要多让）。 */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="agent-scroll flex-1 min-w-0 min-h-0 overflow-y-auto py-4"
        style={{ paddingLeft: 16, paddingRight: 48, paddingBottom: 32 }}
      >
        <div className="flex flex-col min-w-0">
          {activeConv.messages
            .filter(m => m.role !== 'system')
            .map(msg => (
              <div key={msg.id} id={turnAnchorId(msg.id)} className="agent-turn">
                {/* 上下文压缩条目（CompactionItem）：
                    插在触发压缩的那条消息之前，和工具行/思考行是同一套行结构。 */}
                {msg.compaction && (
                  <CompactionItem
                    info={{
                      status: msg.compaction.status,
                      summary: msg.compaction.summary,
                      beforeTokens: msg.compaction.beforeTokens,
                      afterTokens: msg.compaction.afterTokens,
                    }}
                  />
                )}
                <AgentMessage message={msg} />
              </div>
            ))}

          {/* 待定插话气泡（pending-steering，位置：对话流末尾）。 */}
          <SteerPendingBubbles pending={activeConv.pending} />
        </div>
      </div>

      {/* 轮次导航条（TurnNavigator）：
          对话区右边缘、每轮一横、点击跳转。
          它必须在**滚动区外面**（绝对定位挂在这个 relative 容器上），
          否则会跟着内容一起滚走。
          activeTurn 用"当前视口最靠上的那一轮"近似——精确到滚动百分比映射轮次
          反而会在长短不一的轮次里跳错，逐轮量元素位置更准。 */}
      <TurnRail
        conversation={activeConv}
        busyTurn={busyTurn}
        activeTurn={activeTurn}
        onNavigate={(messageId) => {
          const el = document.getElementById(turnAnchorId(messageId))
          el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }}
      />

      {/* 跳到底部浮动按钮 */}
      {!isAtBottom && <BackToBottomButton onClick={() => jumpToEnd()} />}

      {/* 底部工具栏 + 输入区
          这里不加 `borderTop: 1px solid var(--color-border)`。

          这条线有两个问题：
            · 它切消息：横在滚动区和输入区之间，最后一条消息贴到边界时就被它划断，
              看着像"消息被挡住"（视觉上它压在内容上，而不是分开两块）。
            · 它白占空间：1px 的线本身不多，但它是"这里必须有分隔"的暗示，
              加上上下都贴紧的排布，整块底部就没有呼吸感。

          输入区是一个圆角卡片浮在内容之上，靠圆角和背景色和大背景区分，不靠通栏分隔线。
          删掉之后滚动区直接和输入卡片相邻，边界由卡片的圆角自己表达。 */}
      {/* 把输入区的真实高度量出来写进 `--composer-height`。
          轮次导轨的「可用滚动带」是
            `--turn-rail-band: calc(100% - var(--composer-height, 152px))`
          变量没设过时一直在吃 152px 兜底值；导轨的垂直定位按"输入区永远 152px 高"算，
          而输入区在有任务面板 / 排队条时会明显更高 → 导轨会侵入输入区。
          这里用 ResizeObserver 量真实高度写进去（输入区高度随内容变，写死数字必然不对）。
          ⚠️ 写在根节点上（导轨的祖先），导轨那边 `var()` 才拿得到。 */}
      {/* 互动工具面板：附着在输入框上方，属于底部固定区，不跟消息一起滚。
          挂在消息列表末尾时，长题干会跟着滚走、或者被滚动区裁掉。 */}
      <div className="qp-frame">
        <QuestionPanel />
      </div>

      <div
        className="flex-shrink-0 min-w-0 px-3 pb-3 pt-2"
        ref={composerRef}
      >
        <AgentInputBox />
      </div>

      {/* 图片灯箱 —— 全应用唯一的一处挂载。
          会话视图是"所有可能出现图片的地方"的共同祖先
          （消息列表 + 输入框附件栏）；图片打开同一个灯箱，只能挂一处、由 `openLightbox()` 驱动。
          ⚠️ 挂在 rootRef 这个 div 内部而不是外面：它要参与会话视图的层叠上下文。
          ⚠️ 挂载/卸载本身就是"打开/关闭" —— 灯箱靠卸载时的 cleanup 把焦点还给打开者。 */}
      {lightboxTarget && (
        <Lightbox
          src={lightboxTarget.src}
          caption={lightboxTarget.name}
          onClose={() => setLightboxTarget(null)}
        />
      )}
    </div>
  )
}
