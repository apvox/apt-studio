import { Plus, ChevronRight } from 'lucide-react'
import { REL_WUQIAO_AGENTS } from '../../../shared/project-paths'
import { useAgentStore } from '../../../stores/agent-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { useEffect } from 'react'
import { preloadPersona } from './PersonaSkillsView'
import { IconBtn } from '../../ui/IconBtn'
import { HistoryIcon } from './icons/HistoryIcon'
import { host } from '../../../services/ipc-client'
import { shortTitle, shortStamp } from './header-format'
import { useShortcutStore } from '../../../stores/shortcut-store'
import { formatKeys } from '../../../shared/shortcut-map'

/**
 * Agent 面板头部：左侧摆当前对话的标题与时间戳，右侧一排原语按钮
 * （新建会话、历史记录、收起右栏）。标题取第一条用户消息，时间戳用来分辨"哪一次"。
 */
export default function AgentHeader() {
  /* 整店订阅 → selector。4 个里 3 个是 action（引用稳定），
     只有 showHistory 是值 → 拆开后只在它变化时重渲染。 */
  const openConversation = useAgentStore(s => s.openConversation)
  const toggleHistoryPanel = useAgentStore(s => s.toggleHistoryPanel)
  const showHistory = useAgentStore(s => s.showHistory)
  const getActiveConversation = useAgentStore(s => s.getActiveConversation)
  const togglePanel = useLayoutStore(s => s.togglePanel)
  const agentKeys = useShortcutStore(s => s.bindings.toggleAgent)

  // MCP 状态

  /* 预加载人设 —— 人设是全局的（~/.config/wuqiao/AGENTS.md）。
     预载的作用：打开设置时第一帧就是内容，不出现占位/两帧卡顿。 */
  useEffect(() => {
    const home = host.homeDir
    if (home) preloadPersona(`${home}/${REL_WUQIAO_AGENTS}`)
  }, [])

  /** 新建会话 */
  const handleNew = () => {
    openConversation()
  }

  /* 会话里一条非系统消息都没有：先拦住新建入口，免得空会话叠着空会话开出来 */
  const activeConv = getActiveConversation()
  const noMessageYet = !activeConv || activeConv.messages.every(m => m.role === 'system')

  return (
    <div
      className="st-agent-head no-select flex items-center justify-between gap-1.5 flex-shrink-0"
    >
      {/* 标题 —— 当前对话的标题，是头部的主元素：加粗、正文字号、主色；
          右边才是按钮组。标题太长会 ellipsis（配合 title 属性，悬停能看全）。

          标题由 conversation-title.ts 去噪取句（跳过项目简报/版本行/路径），
          同名再补「（2）」。头部这里只做展示预算：
            ① JS 里数字符截到 14 字（不用 CSS `ch` —— `ch` 是 "0" 的宽度，
               一个中文字≈2ch，用 ch 算会少显示一半）
            ② 后面跟一个创建时间的短格式：它是"这是哪一次"最可靠的指纹
               （用 `createdAt` 不用 `updatedAt` —— 后者会变，不适合当身份）
            ③ 完整标题仍在 `title` 属性里，悬停能看全 */}
      <div
        className="flex min-w-0 items-center gap-1.5"
        title={activeConv?.title || '新对话'}
      >
        <span className="min-w-0 truncate" style={{ color: 'var(--color-text)', fontSize: 'var(--ui-text-body)', fontWeight: 500 }}>
          {shortTitle(activeConv?.title || '新对话')}
        </span>
        {activeConv?.createdAt ? (
          <span className="flex-none ui-caption" style={{ color: 'var(--color-text-muted)' }}>
            {shortStamp(activeConv.createdAt)}
          </span>
        ) : null}
      </div>

      {/* 右侧工具按钮组 */}
      <div className="flex items-center gap-1.5 px-0.5 flex-shrink-0">

        {/* 新建对话按钮 */}
        <IconBtn
          label={noMessageYet ? '当前对话为空，请先发送消息' : '新建对话'}
          off={noMessageYet}
          onPress={handleNew}
          scale={18}
          glyph={<Plus size={13} strokeWidth={1.5} />}
        />

        {/* 历史记录按钮 */}
        <IconBtn
          label="历史对话"
          onPress={toggleHistoryPanel}
          pressed={showHistory}
          scale={18}
          glyph={<HistoryIcon />}
        />

        {/* 设置只该有一个入口，菜单入口散在多处本身就是问题。菜单项的去向：
            原 5 项的去向：
              · MCP 服务器 / 技能  → 「设置 → 插件」
              · 清空所有对话       → 「设置 → 通用」底部「危险操作」
              · 人设编辑器         → 「设置 → 提示词模板」的「助手人设」
              · 设定目标…          → 直接删（冗余入口）：
                目标本来就有两条路（/goal 命令 + 输入框上方的 GoalCard 条带），
                GoalCard 自带暂停/恢复/编辑/清除，动作内联在 composer 上下文条带里。 */}


        {/* 收起右栏。箭头在右栏收起后只剩右缘那个「助手」把手（Ctrl+J 也能开合）。 */}
        <IconBtn label={`收起（${formatKeys(agentKeys)}）`} onPress={() => togglePanel('right')} scale={18} glyph={<ChevronRight size={13} strokeWidth={1.6} />} />

        {/* 「关闭 Agent 面板」和上面这个收起键是同一件事，
            同一块 30px 高的地方两个按钮干一件事，所以只留一个。 */}
      </div>
    </div>
  )
}
