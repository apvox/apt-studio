import * as React from 'react'
import { cn } from '../../lib/utils'

export interface SwitchProps {
  /** 当前是否打开 */
  on: boolean
  /** 翻转回调，参数为下一档状态 */
  onFlip: (next: boolean) => void
  /** 禁用：不可交互 */
  off?: boolean
  /** 追加到根节点的类名 */
  extraClass?: string
  'aria-label'?: string
}

/** 40×20 的开关，圆形滑块；主题色取 --color-accent */
export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  ({ on, onFlip, off, extraClass, ...props }, ref) => (
    <button
      {...props}
      ref={ref}
      type="button"
      role="switch"
      aria-checked={on}
      disabled={off}
      onClick={() => onFlip(!on)}
      className={cn(
        'relative inline-flex h-5 w-10 shrink-0 items-center rounded-full transition-colors duration-[var(--transition-fast)]',
        on ? 'bg-[var(--color-accent)]' : 'bg-[var(--color-border)]',
        off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        extraClass
      )}
    >
      <span
        aria-hidden
        className={cn(
          'inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-[var(--transition-fast)]',
          on ? 'translate-x-[22px]' : 'translate-x-[2px]'
        )}
      />
    </button>
  )
)
Switch.displayName = 'Switch'
