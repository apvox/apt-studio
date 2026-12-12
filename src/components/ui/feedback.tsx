/* eslint-disable react-refresh/only-export-components */
/**
 * 反馈层只有两个内核：
 *   阻塞式（confirm / alertError）—— 等用户做决定，返回 Promise<boolean>
 *   非阻塞（toast / actionToast）—— 只告诉结果，自动消失
 * 需要用户决定就用前者，只是通知就用后者。
 */
import { createRoot } from 'react-dom/client'
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AlertCircle, AlertTriangle, CheckCircle2, Info, Sparkles, X } from 'lucide-react'
import { Button } from './Button'

let dialogSeq = 0

/** 挂一个独立 root 到 body；unmount 幂等，重复调用不会炸 */
function mount(render: (done: () => void) => ReactNode): { unmount: () => void } {
  const container = document.createElement('div')
  container.id = `wuqiao-feedback-${++dialogSeq}`
  document.body.appendChild(container)
  const root = createRoot(container)
  let closed = false
  const unmount = () => {
    if (closed) return
    closed = true
    root.unmount()
    container.remove()
  }
  root.render(render(unmount))
  return { unmount }
}

// ===== 阻塞式 =====

export interface DialogOptions {
  title?: string
  message: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

interface DialogViewProps extends DialogOptions {
  /** alert 只有确定键，且默认带错误图标 */
  tone: 'confirm' | 'alert'
  onResolve: (value: boolean) => void
}

/** 退场动画时长，和 CSS 里的 dialog-exit 对齐 */
const EXIT_MS = 200

function DialogView({ tone, title, message, confirmText, cancelText, danger, onResolve }: DialogViewProps) {
  const [leaving, setLeaving] = useState(false)
  const confirmRef = useRef<HTMLButtonElement>(null)
  // 连点确认 / 确认后马上按 Esc 会走到两次 settle，unmount 已卸载的 root 会抛错
  const settled = useRef(false)

  const settle = useCallback(
    (value: boolean) => {
      if (settled.current) return
      settled.current = true
      setLeaving(true)
      setTimeout(() => onResolve(value), EXIT_MS)
    },
    [onResolve]
  )

  useEffect(() => {
    confirmRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') settle(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settle])

  const isAlert = tone === 'alert'

  return (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-[var(--color-backdrop)]"
      style={{ animation: leaving ? 'backdrop-exit 0.15s ease-out both' : 'backdrop-enter 0.25s ease-out both' }}
      onClick={() => settle(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="min-w-[320px] rounded-[var(--radius-2xl)] border border-[var(--color-border)] bg-[var(--color-sidebar)] px-7 pb-5 pt-6 shadow-[var(--shadow-popover)]"
        style={{
          width: 'min(520px, calc(100vw - 48px))',
          animation: leaving ? 'dialog-exit 0.15s ease-out both' : 'dialog-enter 0.25s var(--transition-spring) both',
        }}
        onClick={event => event.stopPropagation()}
      >
        <div className="mb-3.5 flex items-center gap-2.5 text-sm font-semibold leading-snug text-[var(--color-text)]">
          {isAlert && <AlertCircle size={16} className="shrink-0 text-[var(--color-error)]" />}
          {title ?? (isAlert ? '发生错误' : '确认操作')}
        </div>

        <div className="mb-6 whitespace-pre-wrap break-words text-[13px] leading-[1.75] text-[var(--color-text-secondary)]">
          {message}
        </div>

        <div className="flex items-center justify-end gap-2.5">
          {!isAlert && (
            <Button variant="ghost" className="h-8 min-w-[76px] px-4" onClick={() => settle(false)}>
              {cancelText ?? '取消'}
            </Button>
          )}
          <Button
            ref={confirmRef}
            variant={danger ? 'destructive' : 'ai'}
            className="h-8 min-w-[88px] px-4"
            onClick={() => settle(true)}
          >
            {confirmText ?? '确认'}
          </Button>
        </div>
      </div>
    </div>
  )
}

function showDialog(tone: 'confirm' | 'alert', message: string, options?: Partial<DialogOptions>): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    const { unmount } = mount(done => (
      <DialogView
        tone={tone}
        message={message}
        title={options?.title}
        confirmText={options?.confirmText}
        cancelText={options?.cancelText}
        danger={options?.danger}
        onResolve={value => {
          done()
          resolve(value)
        }}
      />
    ))
    void unmount
  })
}

/** 确认对话框；危险操作用 danger: true 让确认键变红 */
export function confirm(message: string, options?: Partial<Omit<DialogOptions, 'message'>>): Promise<boolean> {
  return showDialog('confirm', message, options)
}

/** 错误 / 警告弹窗，只有一个确定键 */
export function alertError(message: string, options?: Partial<Omit<DialogOptions, 'message'>>): Promise<boolean> {
  return showDialog('alert', message, options)
}

// ===== 非阻塞 =====

export type NotifyKind = 'success' | 'error' | 'warning' | 'info' | 'ai'

export interface NotifyAction {
  label: string
  onClick?: () => void | Promise<void>
  variant?: 'primary' | 'ghost'
}

export interface NotifyOptions {
  kind?: NotifyKind
  /** 允许 ReactNode：调用方不该用 emoji 表达语气，和深色主题打架 */
  message: ReactNode
  /** 毫秒；0 = 不自动消失。默认 8000 */
  duration?: number
  actions?: NotifyAction[]
}

interface NotifyItem extends NotifyOptions {
  id: number
}

const ACCENT: Record<NotifyKind, string> = {
  success: 'var(--color-success)',
  error: 'var(--color-error)',
  warning: 'var(--color-warning)',
  info: 'var(--color-accent)',
  ai: 'var(--color-accent)',
}

const ICON_SIZE = 15

const ICON: Record<NotifyKind, ReactNode> = {
  success: <CheckCircle2 size={ICON_SIZE} className="shrink-0 text-[var(--color-success)]" />,
  error: <AlertTriangle size={ICON_SIZE} className="shrink-0 text-[var(--color-error)]" />,
  warning: <AlertTriangle size={ICON_SIZE} className="shrink-0 text-[var(--color-warning)]" />,
  info: <Info size={ICON_SIZE} className="shrink-0 text-[var(--color-accent)]" />,
  ai: <Sparkles size={ICON_SIZE} className="shrink-0 text-[var(--color-accent)]" />,
}

let notifySeq = 0
let pushItem: ((item: NotifyItem) => void) | null = null
let notifyMounted = false

function ensureNotifyContainer(): void {
  if (notifyMounted) return
  notifyMounted = true
  const container = document.createElement('div')
  container.id = 'wuqiao-notify-root'
  document.body.appendChild(container)
  createRoot(container).render(<NotifyContainer />)
}

function NotifyContainer() {
  const [items, setItems] = useState<NotifyItem[]>([])

  useEffect(() => {
    pushItem = item => setItems(prev => [...prev, item])
    return () => {
      pushItem = null
    }
  }, [])

  // 必须是稳定引用：计时器 effect 依赖它，换新函数会重置计时，先弹的永远不消失
  const remove = useCallback((id: number) => {
    setItems(prev => prev.filter(item => item.id !== id))
  }, [])

  return (
    <div className="pointer-events-none fixed bottom-10 right-5 z-[9999] flex flex-col gap-2">
      {items.map(item => (
        <NotifyView key={item.id} item={item} onRemove={remove} />
      ))}
    </div>
  )
}

function NotifyView({ item, onRemove }: { item: NotifyItem; onRemove: (id: number) => void }) {
  const [leaving, setLeaving] = useState(false)
  const kind = item.kind ?? 'info'
  const duration = item.duration ?? 8000

  useEffect(() => {
    if (!duration) return
    const startExit = setTimeout(() => setLeaving(true), Math.max(0, duration - 300))
    const dispose = setTimeout(() => onRemove(item.id), duration)
    return () => {
      clearTimeout(startExit)
      clearTimeout(dispose)
    }
  }, [item.id, duration, onRemove])

  // 进度条只靠 CSS 变量计时，不参与渲染循环
  const vars = { '--toast-duration': `${duration}ms`, '--toast-accent': ACCENT[kind] } as CSSProperties

  return (
    <div
      className={[
        'wuqiao-toast pointer-events-auto',
        `wuqiao-toast--${kind}`,
        leaving ? 'animate-toast-exit' : 'animate-toast-enter',
        duration ? '' : 'wuqiao-toast--static',
      ].join(' ')}
      style={vars}
      role={kind === 'error' ? 'alert' : 'status'}
    >
      <span className="wuqiao-toast__icon">{ICON[kind]}</span>
      <div className="wuqiao-toast__body">{item.message}</div>
      <button type="button" className="wuqiao-toast__close" onClick={() => onRemove(item.id)} aria-label="关闭">
        <X size={12} />
      </button>

      {!!item.actions?.length && (
        <div className="wuqiao-toast__actions">
          {item.actions.map((action, index) => (
            <button
              key={index}
              type="button"
              className={`wuqiao-toast__action${action.variant === 'ghost' ? ' is-ghost' : ''}`}
              onClick={async () => {
                await action.onClick?.()
                onRemove(item.id)
              }}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function notify(options: NotifyOptions): void {
  ensureNotifyContainer()
  const item: NotifyItem = { id: ++notifySeq, duration: 8000, ...options }
  // 容器首帧还没挂上 _addItem，等一帧再推
  requestAnimationFrame(() => pushItem?.(item))
}

export const toast = {
  /* 成功不打扰：界面本身已经变了，再弹一条只是噪音，还会盖住正文右下角。
     API 保留成空实现，调用点不用一处处删，也别再有人加回来。 */
  success: (_message?: ReactNode, _duration?: number) => {},
  error: (message: ReactNode, duration = 5000) => notify({ kind: 'error', message, duration }),
  warning: (message: ReactNode, duration = 4500) => notify({ kind: 'warning', message, duration }),
  info: (message: ReactNode, duration = 4000) => notify({ kind: 'info', message, duration }),
}

export interface ActionToastOptions {
  type?: ActionToastType
  message: ReactNode
  actions?: ActionToastAction[]
  duration?: number
}

/** 带操作按钮的通知，例如「已删除 · 撤销」 */
export const actionToast = {
  show: (options: ActionToastOptions) =>
    notify({
      kind: (options.type ?? 'info') as NotifyKind,
      message: options.message,
      duration: options.duration,
      actions: options.actions,
    }),
}

// ===== 旧类型名，保持对外兼容 =====

export type ToastType = 'success' | 'error' | 'info' | 'warning'
export type ActionToastType = 'success' | 'info' | 'warning' | 'ai'
export type ActionToastAction = NotifyAction
