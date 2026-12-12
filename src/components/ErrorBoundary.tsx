import { Component } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { ReactNode, ErrorInfo } from 'react'

import { host } from '../services/ipc-client'

interface Props {
  children: ReactNode
  fallbackLabel?: string
  /**
   * 上游数据变了就把错误状态清掉、重试一次。
   * 崩溃多半是内存里那条坏消息导致的，重发后消息数组变了 ⇒ 这里复位，用户不用刷新。
   */
  resetKey?: string | number
}

type ErrorState = {
  hasError: boolean
  error: Error | null
  componentStack: string
}

/** 崩溃落盘文件（放在 ~/.wuqiao-home 下） */
const CRASH_FILE_NAME = 'last-crash.json'

interface CrashPayload {
  label: string
  message: string
  stack: string
  componentStack: string
  time: string
  url: string
}

/** 把异常规整成可序列化的快照；字段缺省时退化成空串，不让落盘链路再抛 */
function buildCrashPayload(label: string, error: Error, componentStack: string): CrashPayload {
  return {
    label,
    message: error?.message ?? String(error),
    stack: error?.stack ?? '',
    componentStack,
    time: new Date().toISOString(),
    url: typeof location === 'undefined' ? '' : location.href,
  }
}

/** 消息段：拿不到 Error 对象时退化成字符串；没有消息就不占位，避免留一条空行 */
function CrashMessage({ error }: { error: Error | null }) {
  const message = error instanceof Error ? error.message : error ? String(error) : ''
  if (!message) return null
  return <p className="max-w-full break-all text-xs text-[var(--color-error)]">{message}</p>
}

/** 组件栈段：只有拿到栈信息才渲染盒子；空栈时标题与消息已经能说明问题 */
function CrashStack({ stack }: { stack: string }) {
  if (!stack) return null
  return (
    <pre className="max-h-[200px] max-w-full overflow-auto whitespace-pre-wrap break-all rounded-[var(--radius-md)] bg-[color-mix(in_srgb,var(--color-error)_10%,transparent)] px-3 py-2 text-xs text-[var(--color-error)]">
      {stack}
    </pre>
  )
}

export class ErrorBoundary extends Component<Props, ErrorState> {
  state: ErrorState = { hasError: false, error: null, componentStack: '' }

  static getDerivedStateFromError(error: Error): Partial<ErrorState> {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? '' })
    console.error('[ErrorBoundary]', this.props.fallbackLabel || '组件渲染出错', error, info)
    this.persistCrash(error, info.componentStack ?? '')
  }

  componentDidUpdate(prevProps: Props): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.reset()
    }
  }

  /** 崩溃写盘到 ~/.wuqiao/last-crash.json：用户报"渲染失败"时，不用开 DevTools 也能拿到堆栈 */
  private persistCrash(error: Error, componentStack: string): void {
    const label = this.props.fallbackLabel || '组件渲染出错'
    const payload = buildCrashPayload(label, error, componentStack)
    // 崩溃处理里不能抛：整条链都吞掉错误
    void (async () => {
      try {
        const home = await host.invoke('config:get-wuqiao-home')
        if (!home) return
        await host.invoke('fs:write-file', `${home}/${CRASH_FILE_NAME}`, JSON.stringify(payload, null, 2))
      } catch {
        /* 落盘失败就算了 */
      }
    })()
  }

  private reset = (): void => {
    this.setState({ hasError: false, error: null, componentStack: '' })
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children

    return (
      <div
        role="alert"
        className="flex h-full flex-col items-center justify-center gap-3 bg-[var(--color-editor-bg)] p-6 text-[var(--color-text)]"
      >
        <AlertTriangle size={32} strokeWidth={1.5} />
        <p className="text-sm font-semibold">{this.props.fallbackLabel || '组件渲染出错'}</p>
        <CrashMessage error={this.state.error} />
        <CrashStack stack={this.state.componentStack} />
        <button
          type="button"
          onClick={this.reset}
          className="mt-2 cursor-pointer rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-hover)] px-4 py-1.5 text-[0.8rem] text-[var(--color-text)] transition-colors"
        >
          重试
        </button>
      </div>
    )
  }
}
