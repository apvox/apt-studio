import { useEffect, useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'

/**
 * 菜单动作：一条可以被执行的菜单项。
 *
 * 执行体收在 `run` 里（点按或回车后跑）；`hint` 只是展示在右侧的补充说明
 * （快捷键、当前不可用的原因），不参与行为；`danger` 标记需要谨慎对待的操作。
 * 条目本身不持有"菜单怎么打开、什么时候关"的状态，那是容器的职责。
 */
export interface MenuAction {
  /** 条目标识，同时作为列表 key */
  id: string
  /** 行内主文案 */
  label: string
  /** 左侧图标槽（可选） */
  icon?: ReactNode
  /** 右侧补充说明：快捷键或不可用原因（可选） */
  hint?: string
  /** 危险操作，整行按错误色渲染 */
  danger?: boolean
  /** 禁用态：置灰且不可点 */
  disabled?: boolean
  /** 执行体：菜单关闭之后调用 */
  run: () => void
}

/** 菜单分隔规则：不挂任何动作，只负责把相邻两组动作在视觉上分开 */
export interface MenuRule {
  id: string
  rule: 'divider'
}

export type MenuEntry = MenuAction | MenuRule

interface ContextMenuProps {
  entries: MenuEntry[]
  /** 视口坐标（clientX / clientY） */
  position: { x: number; y: number }
  onClose: () => void
}

const EDGE = 8

const isRule = (entry: MenuEntry): entry is MenuRule => 'rule' in entry && entry.rule === 'divider'

/** 动作行三态外观：禁用 > 危险 > 普通；基类与状态类分开拼，输出顺序与原实现一致 */
function actionClass(action: MenuAction): string {
  /* 菜单项属于「标签」这一档（--ui-text-label 13px），不是 caption。
     以前写 text-xs（12px）+ py-1.5：1080p 上退后一步就认不出字。
     菜单是"只出现一瞬、要靠扫一眼读"的东西，字号与行内距都跟标签档对齐。 */
  const base =
    'flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-2 text-left ui-label transition-colors focus-visible:outline-none'
  const state = action.disabled
    ? 'cursor-not-allowed text-[var(--color-text-muted)] opacity-45'
    : action.danger
      ? 'text-[var(--color-error)] hover:bg-[color-mix(in_srgb,var(--color-error)_12%,transparent)] focus:bg-[color-mix(in_srgb,var(--color-error)_12%,transparent)]'
      : 'text-[var(--color-text)] hover:bg-[var(--color-hover)] focus:bg-[var(--color-hover)]'
  return `${base} ${state}`
}

/** 图标槽配色：危险项随错误色，否则走次文本色 */
function iconClass(danger?: boolean): string {
  return ['flex w-4 shrink-0 items-center', danger ? 'text-[var(--color-error)]' : 'text-[var(--color-text-secondary)]'].join(' ')
}

/**
 * 右键菜单：贴边自动翻转，Esc / 点外面关闭，上下键在可用项之间移动。
 * 位置在测量后直接写 DOM，避免先渲染到屏幕外再跳回来。
 */
export function ContextMenu({ entries, position, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])

  useLayoutEffect(() => {
    const node = menuRef.current
    if (!node) return
    const { width, height } = node.getBoundingClientRect()
    node.style.left = `${Math.max(EDGE, Math.min(position.x, window.innerWidth - width - EDGE))}px`
    node.style.top = `${Math.max(EDGE, Math.min(position.y, window.innerHeight - height - EDGE))}px`
    node.style.visibility = 'visible'
  }, [position.x, position.y, entries])

  useEffect(() => {
    const firstEnabled = itemRefs.current.find(node => node && !node.disabled)
    firstEnabled?.focus()

    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [onClose])

  const moveFocus = (direction: 1 | -1) => {
    const enabled = itemRefs.current.filter((node): node is HTMLButtonElement => !!node && !node.disabled)
    if (enabled.length === 0) return
    const current = enabled.indexOf(document.activeElement as HTMLButtonElement)
    const next = current < 0 ? 0 : (current + direction + enabled.length) % enabled.length
    enabled[next].focus()
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(event.key === 'ArrowDown' ? 1 : -1)
    }
  }

  let itemIndex = -1

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-orientation="vertical"
      className="fixed z-[9999] min-w-[240px] select-none rounded-[var(--radius-xl)] border border-[var(--color-border)] bg-[var(--color-sidebar)] py-1.5 shadow-[var(--shadow-popover)]"
      style={{ left: position.x, top: position.y, visibility: 'hidden' }}
      onContextMenu={event => event.preventDefault()}
      onKeyDown={onKeyDown}
    >
      {entries.map(entry => {
        if (isRule(entry)) {
          return <div key={entry.id} role="separator" className="mx-2 my-1.5 h-px bg-[var(--color-border)]" />
        }

        itemIndex += 1
        const slot = itemIndex
        return (
          <button
            key={entry.id}
            ref={node => { itemRefs.current[slot] = node }}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            onClick={() => {
              onClose()
              entry.run()
            }}
            className={actionClass(entry)}
          >
            {entry.icon && (
              <span
                aria-hidden
                className={iconClass(entry.danger)}
              >
                {entry.icon}
              </span>
            )}
            <span className="flex-1">{entry.label}</span>
            {entry.hint && (
              <span className="ml-2 shrink-0 font-mono ui-caption text-[var(--color-text-muted)] opacity-60">
                {entry.hint}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
