/**
 * / 命令菜单：搜索并选择斜杠命令。上下键移动，回车执行。
 * 与 @ 菜单同样的定位方式：fixed 挂到视口，避免被输入容器裁掉。
 * 定位与键盘导航复用 `popup-menu.ts`，这里只管条目渲染。
 */
import { Sparkles, Zap } from 'lucide-react'
import { searchSlashCommands, type SlashCommand } from '../../../services/agent/intent-router'
import { usePopupAnchor, usePopupList } from './popup-menu'

interface CommandMenuProps {
  /** 斜杠后面已经敲进去的那截草稿，既是过滤词也是要展示的原文 */
  draft: string
  /** 选中一条命令：由调用方决定是改写草稿还是直接执行 */
  onRun: (command: SlashCommand) => void
  /** 菜单要求收起（Esc、点到别处、候选为空） */
  onDismiss: () => void
  /** 相对视口的落点；缺省时由锚点钩子自己算 */
  anchor?: { bottom: number; left: number }
}

/** 技能来源的标记：告诉人这条命令背后是一份 SKILL.md，不是内置动作 */
function SkillTag() {
  return (
    <span className="ui-caption shrink-0 rounded-full bg-[rgba(34,197,94,0.12)] px-1.5 py-0.5 text-[#22c55e]">Skill</span>
  )
}

export default function SlashCommandMenu({ draft, onRun, onDismiss, anchor }: CommandMenuProps) {
  const candidates = searchSlashCommands(draft)
  const { menuRef, style } = usePopupAnchor(anchor)
  const { cursor, setCursor } = usePopupList({
    count: candidates.length,
    onPick: index => { const command = candidates[index]; if (command) onRun(command) },
    onClose: onDismiss,
    resetKey: draft,
  })

  if (candidates.length === 0) return null

  return (
    <div
      ref={menuRef}
      role="listbox"
      className="fixed z-[9999] w-[280px] overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-sidebar)] py-1 shadow-[0_8px_24px_rgba(0,0,0,0.25)]"
      style={{ ...style, maxHeight: 300 }}
    >
      <div className="ui-caption px-3 py-1 text-[var(--color-text-muted)]">命令</div>
      {candidates.map((command, index) => (
        <button
          key={command.id}
          type="button"
          role="option"
          aria-selected={index === cursor}
          onClick={() => onRun(command)}
          onMouseEnter={() => setCursor(index)}
          className={[
            'flex w-full items-center gap-2 px-3 py-1.5 text-left ui-body text-[var(--color-text)] transition-colors',
            index === cursor ? 'bg-[var(--color-hover)]' : '',
          ].join(' ')}
        >
          <span className="text-[var(--color-accent)]">
            {command.origin === 'skill' ? <Sparkles size={13} /> : <Zap size={13} />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-medium">/{command.id}</div>
            <div className="ui-caption min-w-0 truncate text-[var(--color-text-muted)]">{command.summary}</div>
          </div>
          {command.origin === 'skill' && <SkillTag />}
        </button>
      ))}
    </div>
  )
}
