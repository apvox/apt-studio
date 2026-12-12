/**
 * @ 提及菜单：列出可引用的上下文资源，上下键选择、回车确认。
 * 用 fixed 定位，避免被输入框所在容器的 overflow 裁掉。
 * 定位与键盘导航复用 `popup-menu.ts`，这里只管条目渲染。
 */
import { searchMentionTargets, type MentionTarget } from '../../../services/agent/intent-router'
import { usePopupAnchor, usePopupList } from './popup-menu'

interface MentionMenuProps {
  /** @ 后面已经敲进去的那截字，用来过滤候选 */
  keyword: string
  /** 选中一条引用项：由调用方把它插进输入框 */
  onPick: (target: MentionTarget) => void
  /** 菜单要求收起（Esc、点到别处、候选为空） */
  onDismiss: () => void
  /** 相对视口的落点；缺省时由锚点钩子自己算 */
  anchor?: { bottom: number; left: number }
}

export default function MentionMenu({ keyword, onPick, onDismiss, anchor }: MentionMenuProps) {
  const candidates = searchMentionTargets(keyword)
  const { menuRef, style } = usePopupAnchor(anchor)
  const { cursor, setCursor } = usePopupList({
    count: candidates.length,
    onPick: index => { const target = candidates[index]; if (target) onPick(target) },
    onClose: onDismiss,
    resetKey: keyword,
  })

  if (candidates.length === 0) return null

  return (
    <div
      ref={menuRef}
      role="listbox"
      className="fixed z-[9999] w-60 overflow-y-auto rounded-lg border border-[var(--color-border)] bg-[var(--color-sidebar)] py-1 shadow-[0_8px_24px_rgba(0,0,0,0.25)]"
      style={{ ...style, maxHeight: 260 }}
    >
      <div className="ui-caption px-3 py-1 text-[var(--color-text-muted)]">引用上下文</div>
      {candidates.map((target, index) => {
        const Glyph = target.glyph
        return (
          <button
            key={target.token}
            type="button"
            role="option"
            aria-selected={index === cursor}
            onClick={() => onPick(target)}
            onMouseEnter={() => setCursor(index)}
            className={[
              'flex w-full items-center gap-2 px-3 py-1.5 text-left ui-body text-[var(--color-text)] transition-colors',
              index === cursor ? 'bg-[var(--color-hover)]' : '',
            ].join(' ')}
          >
            <span className="ui-emphasis inline-flex text-[var(--color-text-muted)]">
              <Glyph size={13} strokeWidth={1.5} />
            </span>
            <span className="font-medium">{target.label}</span>
          </button>
        )
      })}
    </div>
  )
}
