/**
 * 无巧的表单标签。自有实现。
 * 小号字、次色、块级，与控件留 4px。
 */
import * as React from 'react'
import { cn } from '../../lib/utils'

const LabelComponent = React.forwardRef<HTMLLabelElement, React.LabelHTMLAttributes<HTMLLabelElement>>(
  ({ className, ...props }, ref) => (
    <label
      ref={ref}
      className={cn(
        'mb-1 block ui-label font-medium leading-none text-[var(--color-text-muted)]',
        'peer-disabled:cursor-not-allowed peer-disabled:opacity-70',
        className
      )}
      {...props}
    />
  )
)

LabelComponent.displayName = 'Label'

export const Label = LabelComponent

