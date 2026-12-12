import { Close, Content, Description, Overlay, Portal, Root, Title, Trigger } from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { ComponentProps, HTMLAttributes } from 'react'
import { cn } from '../../lib/utils'

/**
 * Radix Dialog 的样式壳。React 19 下 ref 就是普通 prop，不套 forwardRef。
 * 遮罩不做 backdrop-blur：滚动时每帧都要重算模糊，掉帧肉眼可见。
 */

const Dialog = Root
const DialogTrigger = Trigger
const DialogPortal = Portal
const DialogClose = Close

const PANEL = [
  'wuqiao-dialog-content',
  'fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2',
  'w-full max-w-lg rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] outline-none',
  'shadow-[0_25px_50px_-12px_rgba(0,0,0,0.25)]',
].join(' ')

const SECTION = 'px-6 py-4'

function DialogOverlay({ className, ...props }: ComponentProps<typeof Overlay>) {
  return <Overlay className={cn('wuqiao-dialog-overlay fixed inset-0 z-50 bg-black/30', className)} {...props} />
}

interface DialogContentProps extends ComponentProps<typeof Content> {
  /** 自带右上角关闭键；表单类对话框想自己控制时可以关掉 */
  hideClose?: boolean
}

function DialogContent({ className, children, hideClose = false, ...props }: DialogContentProps) {
  return (
    <Portal>
      <DialogOverlay />
      <Content className={cn(PANEL, className)} {...props}>
        {children}
        {!hideClose && (
          <Close
            aria-label="关闭"
            className="absolute right-4 top-2 rounded-xl p-1 text-[var(--color-text-muted)] opacity-60 transition-all duration-200 hover:bg-[var(--color-hover)] hover:opacity-100"
          >
            <X size={16} />
          </Close>
        )}
      </Content>
    </Portal>
  )
}

function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn(SECTION, 'border-b border-[var(--color-border)]', className)} {...props} />
}

function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(SECTION, 'flex items-center justify-between border-t border-[var(--color-border)]', className)}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: ComponentProps<typeof Title>) {
  return <Title className={cn('ui-emphasis font-semibold text-[var(--color-text)]', className)} {...props} />
}

function DialogDescription({ className, ...props }: ComponentProps<typeof Description>) {
  return <Description className={cn('ui-body text-[var(--color-text-muted)]', className)} {...props} />
}

export { Dialog, DialogPortal, DialogOverlay, DialogClose, DialogTrigger }
export { DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription }
