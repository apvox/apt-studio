/**
 * 无巧的文本输入框。自有实现。
 *
 * type="number" 的既有行为保留：
 * - 编辑中允许清空，不拦删除；
 * - 失焦时为空则回到 min（没设 min 则为 "0"），走 native setter + input 事件让 React 感知；
 * - 业务传入的 onBlur 在其后照常执行。
 */
import * as React from 'react'
import { cn } from '../../lib/utils'

const FIELD =
  'flex h-9 w-full rounded-[var(--dsw-radius-md)] border border-[var(--color-border)] ' +
  'bg-[var(--color-panel)] px-3 ui-label text-[var(--color-text)] ' +
  'placeholder:text-[var(--color-text-muted)] transition-all duration-200 ease-out ' +
  // 聚焦只让边框变色贴合，不叠独立 ring，避免"原框 + 高亮环"两条线
  'focus:outline-none focus:border-[var(--color-accent)] hover:border-[var(--color-text-muted)] ' +
  'disabled:cursor-not-allowed disabled:opacity-50'

/** 绕过 React 的受控缓存写入值，再用 input 事件把变更送回去 */
function setNativeValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type, onBlur, min, ...props }, ref) => {
    const handleBlur = (event: React.FocusEvent<HTMLInputElement>) => {
      if (type === 'number' && event.target.value === '') {
        setNativeValue(event.target, min != null ? String(min) : '0')
      }
      onBlur?.(event)
    }

    return <input ref={ref} type={type} min={min} onBlur={handleBlur} className={cn(FIELD, className)} {...props} />
  }
)
Input.displayName = 'Input'

export { Input }

