import type { ReactNode } from 'react'
import type { ModelProfile } from '../../../shared/ipc-channels'

/**
 * Agent 输入框下拉菜单项（从 AgentInputBox 拆出，只负责"一行长什么样"）
 *
 * 模型与推理档位原来各有一套入口：模型在菜单里选、档位靠 hover 浮出来。
 * 现在合并成同一个菜单，推理等级是菜单末尾的一段——同一个概念只留一个入口，
 * 找模型的人不必再猜"档位藏哪儿"。
 */

/**
 * 上下文菜单项
 *
 * 每行是「图标 + 标题 + 右对齐的说明」。说明这一格是后加的，理由很实在：
 * 加号菜单原来只有几个词（提及章节/文件、工作流命令、引用当前章节、添加图片或文件），
 * 光看名字猜不出点了会怎样 —— "工作流命令"和"引用当前章节"都是往草稿里塞东西，
 * 但塞的完全不是一回事。补一行说明，用户不用先试一遍。
 *
 * 说明**必须 truncate**：它是补充信息，把行撑成两行反而更难扫；
 *    名字长的时候，先让说明让位。
 */
export function ContextMenuItem({
  icon,
  label,
  desc,
  onClick,
  disabled,
  hint,
  active,
  id,
}: {
  icon: ReactNode
  label: string
  /** 右对齐的一句话说明（可选） */
  desc?: string
  onClick: () => void
  disabled?: boolean
  /**
   * 不可用时的原因（替代 desc 显示在右边）。
   * 为什么要有它：点了没反应却看不出为什么，用户只会以为菜单坏了。
   * 把「会话未连接」写在行里，用户不用点就知道现在用不了。
   */
  hint?: string
  /** 键盘高亮（由父组件的 menuIndex 驱动） */
  active?: boolean
  /** 给 aria-activedescendant 用的 id */
  id?: string
}) {
  const trailing = disabled && hint ? hint : desc
  return (
    <button
      id={id}
      role="menuitem"
      aria-disabled={disabled || undefined}
      title={disabled ? hint : undefined}
      /* 用 `onMouseDown` 而不是 `onClick`：
         菜单打开期间 composer 表面保持焦点，行在 mousedown 时完成 pick。
         为什么必须是 mousedown：click 之前浏览器会先把焦点移到被点的元素上，
         于是**焦点离开了编辑器** —— 用户点完一项之后没法接着打字，
         而且键盘高亮状态也跟着乱。
         mousedown 里 preventDefault 阻止这个默认的焦点转移，pick 照常发生。 */
      onMouseDown={(e) => {
        if (disabled) return
        e.preventDefault()          // ← 关键：不让焦点从编辑器跑掉
        onClick()
      }}
      disabled={disabled}
      className="w-full flex items-center gap-1.5 px-2 h-[34px] ui-body transition-colors"
      style={{
        color: disabled ? 'var(--color-text-muted)' : 'var(--color-text)',
        cursor: disabled ? 'not-allowed' : 'pointer',
        // 键盘高亮和鼠标悬停用同一种底色 —— 用户看不出是通过哪条路选中的
        backgroundColor: active && !disabled ? 'var(--color-hover)' : 'transparent',
      }}
      onMouseEnter={e => {
        if (!disabled) e.currentTarget.style.backgroundColor = 'var(--color-hover)'
      }}
      onMouseLeave={e => {
        // 鼠标移开时若该项仍是键盘高亮项，不要清掉底色（否则键盘走位会被鼠标抹掉）
        e.currentTarget.style.backgroundColor = active && !disabled ? 'var(--color-hover)' : 'transparent'
      }}
    >
      <span className="flex-none" style={{ color: 'var(--color-text-secondary)' }}>{icon}</span>
      <span className="flex-none">{label}</span>
      {trailing && (
        <span className="ml-auto ui-caption truncate" style={{ color: 'var(--color-text-muted)' }}>
          {trailing}
        </span>
      )}
    </button>
  )
}

// 删除 ModeMenuItem（连带 AgentMode 引用）：
//   模式菜单已从 AgentInputBox 移除，这个组件再无调用者；
//   而它依赖的 AgentMode 类型也随模式系统一起删了。
//   需要「先出方案等确认」时再重建，但那应该是交互流程而不是下拉菜单。

/** 模型菜单项 */
export function ModelMenuItem({
  model,
  isActive,
  onClick,
}: {
  model: ModelProfile
  isActive: boolean
  onClick: () => void
}) {
  // 这里原来有 hovered / effort / setGlobalEffort 三个状态，
  //   是给「hover 模型名弹出一排档位按钮」用的。那套已经删了（搬到 AgentInputBox 的
  //   模型菜单底部，做成「推理等级」一段），所以这三个都成了未使用变量——tsc 直接报。
  //   一起清掉：留着只会让下一个人以为这里还有档位交互。
  return (
    <div
      onClick={onClick}
      className="w-full flex items-center justify-between px-3 py-1.5 ui-body transition-colors cursor-pointer"
      style={{
        backgroundColor: isActive ? 'var(--color-hover)' : 'transparent',
      }}
      onMouseEnter={e => {
        if (!isActive) e.currentTarget.style.backgroundColor = 'var(--color-hover)'
      }}
      onMouseLeave={e => {
        if (!isActive) e.currentTarget.style.backgroundColor = 'transparent'
      }}
    >
      <span
        className="font-medium truncate"
        style={{ color: 'var(--color-text)' }}
      >
        {model.name}
      </span>
      {/* 模型行只留名称与 provider 徽章；推理等级放在模型菜单底部统一选择。
          不在 hover 里浮出档位按钮：不 hover 就看不到，且模型与档位会变成两套入口。
          适配器没提供推理元数据时不显示推理行。 */}
      {model.provider && (
        <span
          className="ml-2 ui-caption px-1.5 py-0.5 rounded-full flex-shrink-0"
          style={{
            backgroundColor: 'var(--color-border)',
            color: 'var(--color-text-muted)',
          }}
        >
          {model.provider}
        </span>
      )}
    </div>
  )
}
