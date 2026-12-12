/**
 * 无巧的按钮。自有实现，不使用 class-variance-authority / radix-slot
 * （变体与尺寸表见下）。
 *
 * 约定：
 * - 基础层只放"所有按钮都该有"的东西：对齐、过渡、焦点环、点按回弹。
 * - 变体与尺寸各自一张表，取值集中在此，调用处只认 variant / size 两个词。
 * - 原生 `type` 默认 button，避免表单里误提交。
 */
import * as React from 'react'
import { cn } from '../../lib/utils'

export type ButtonVariant = 'default' | 'ai' | 'destructive' | 'success' | 'outline' | 'ghost'
export type ButtonSize = 'default' | 'sm' | 'lg' | 'icon'

const BASE =
  'inline-flex cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap ' +
  'ui-label font-medium duration-200 ease-out active:scale-[0.96] ' +
  'transition-[background-color,border-color,color,box-shadow,filter,transform] ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ' +
  'focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--color-bg)] ' +
  'disabled:pointer-events-none disabled:opacity-50'

const VARIANT: Record<ButtonVariant, string> = {
  default: 'bg-[var(--color-accent)] text-white shadow-sm hover:brightness-110',
  ai: 'ai-glow relative overflow-hidden text-white shadow-sm hover:shadow-md',
  destructive:
    'bg-[var(--color-error)] text-white shadow-sm hover:brightness-110 hover:shadow-md hover:shadow-[var(--color-error)]/30',
  success:
    'bg-[var(--color-success)] text-white shadow-sm hover:brightness-110 hover:shadow-md hover:shadow-[var(--color-success)]/30',
  outline:
    'border border-[var(--color-border)] bg-transparent text-[var(--color-text)] hover:border-[var(--color-accent)] hover:bg-[var(--color-hover)] hover:text-[var(--color-accent)]',
  ghost: 'text-[var(--color-text-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-text)]',
}

/** 高 28 / 24 / 32；sm 的内边距留在 12px，中文两字才不会贴边 */
const SIZE: Record<ButtonSize, string> = {
  default: 'h-7 rounded-[var(--radius-md)] px-3 py-1',
  sm: 'h-6 rounded-[var(--radius-sm)] px-3 py-0.5',
  lg: 'h-8 rounded-[var(--radius-lg)] px-4 py-1.5',
  icon: 'h-7 w-7 rounded-[var(--radius-md)] p-0',
}

/** 拼出按钮的完整类名。需要给非 button 元素套同一套外观时可直接调用。 */
export function buttonClass(variant: ButtonVariant = 'default', size: ButtonSize = 'default', extra?: string) {
  return cn(BASE, VARIANT[variant], SIZE[size], extra)
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'default', type = 'button', ...props }, ref) => (
    <button ref={ref} type={type} className={buttonClass(variant, size, className)} {...props} />
  )
)
Button.displayName = 'Button'

export { Button }

