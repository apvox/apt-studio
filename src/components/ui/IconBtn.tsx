import type { ReactNode } from 'react'

/**
 * 通用图标按钮原语。尺寸档位：活动栏 22、工具窗口栏 18、目录树 14、状态栏 12。
 * 配色全走 CSS 变量：hover / 激活 / 禁用由属性选择器接管，不再逐帧写 style。
 */
export interface IconBtnProps {
  /** 按钮里的图标节点 */
  glyph: ReactNode
  /** 无障碍名称，同时作为悬浮提示 */
  label: string
  /** 点按回调 */
  onPress?: () => void
  /** 禁用态：置灰且不可点 */
  off?: boolean
  /** 按下/激活态（切换类按钮用） */
  pressed?: boolean
  /** 徽标计数：大于 0 时右上角显示小圆点 */
  count?: number
  /** 尺寸档位 */
  scale?: 12 | 14 | 18 | 22
}

const BOX: Record<NonNullable<IconBtnProps['scale']>, string> = {
  12: 'h-3 w-3',
  14: 'h-3.5 w-3.5',
  18: 'h-[18px] w-[18px]',
  22: 'h-[22px] w-[22px]',
}

function Dot({ count }: { count: number }) {
  if (count <= 0) return null
  return <span aria-hidden className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-[var(--color-accent)]" />
}

export function IconBtn({ glyph, label, onPress, off, pressed, count = 0, scale = 22 }: IconBtnProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed || undefined}
      disabled={off}
      data-active={pressed || undefined}
      onClick={onPress}
      className={[
        BOX[scale],
        'relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded transition-colors',
        'text-[var(--color-text-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]',
        'data-[active]:bg-[var(--color-hover)] data-[active]:text-[var(--color-text)]',
        'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent',
      ].join(' ')}
    >
      {glyph}
      <Dot count={count} />
    </button>
  )
}
