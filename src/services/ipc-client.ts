/**
 * 渲染进程访问主进程的唯一入口。
 *
 * 这里刻意不提供"按域包装"的方法（如 `host.books.list()`）：
 * 通道名本身就是契约的一部分，包装一层只会让"这个调用对应哪条通道"变得难查；
 * 直接 `host.invoke('books:list')` 的好处是通道名在代码里可检索、可 grep 到契约表。
 *
 * 类型从契约表推导，写错通道或参数在编译期就报错，而不是运行时"点了没反应"。
 *
 * 不在 Electron 里（拿浏览器打开 vite 页调试）时给出一个惰性实现：
 * 请求直接 reject 并说明原因，订阅返回空退订函数。调用方不必到处判空。
 */
import type { InvokeChannel, InvokeArgs, InvokeReturn, PushChannel, PushPayload, CastChannel, CastArgs } from '../shared/ipc-channels'

type Listener = (...args: unknown[]) => void
type Unsubscribe = () => void

/** preload 通过 contextBridge 暴露的形状。两边只靠这个类型对齐，没有第三处声明。 */
interface HostBridge {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
  on: (channel: string, listener: Listener) => Unsubscribe
  once: (channel: string, listener: Listener) => void
  send: (channel: string, ...args: unknown[]) => void
  zoom: {
    setLevel: (level: number) => void
    setFactor: (factor: number) => void
    getLevel: () => number
  }
  homeDir: string
}

const NO_UNSUBSCRIBE: Unsubscribe = () => {}

/**
 * 浏览器环境下的替身。
 * 只警告一次：这个页面里每一次调用都会走到这里，逐次刷屏没有信息增益。
 *
 * 它**不进缓存**：缓存只存真正注入的那个桥。否则一次"还没注入就调了一次"
 * 会把整页永久钉在离线状态上（测试里尤其明显：先调一次再设桩，桩就永远读不到）。
 */
const OFFLINE: HostBridge = {
  invoke: () => Promise.reject(new Error('当前页面不在 Electron 环境中')),
  on: () => NO_UNSUBSCRIBE,
  once: () => {},
  send: () => {},
  zoom: { setLevel: () => {}, setFactor: () => {}, getLevel: () => 0 },
  homeDir: '',
}

let cached: HostBridge | null = null
let warned = false

/** 注入发生在 preload 阶段、页面脚本执行之前，所以取到一次就可以一直用 */
function bridge(): HostBridge {
  if (cached) return cached
  const injected = (window as unknown as { wuqiaoHost?: HostBridge }).wuqiaoHost
  if (injected) {
    cached = injected
    return cached
  }
  if (!warned) {
    warned = true
    console.warn('[IPC] 没有检测到 wuqiaoHost：当前页面不在 Electron 渲染进程里')
  }
  return OFFLINE
}

export const host = {
  /** 请求主进程并等返回值 */
  invoke: <C extends InvokeChannel>(channel: C, ...args: InvokeArgs<C>): Promise<InvokeReturn<C>> =>
    bridge().invoke(channel, ...args) as Promise<InvokeReturn<C>>,

  /** 订阅主进程推送，返回退订函数（重复调用安全） */
  on: <C extends PushChannel>(channel: C, receive: (payload: PushPayload<C>) => void): Unsubscribe =>
    bridge().on(channel, receive as Listener),

  /** 只收一次 */
  once: <C extends PushChannel>(channel: C, receive: (payload: PushPayload<C>) => void): void =>
    bridge().once(channel, receive as Listener),

  /** 单向发送，不关心主进程是否处理 */
  send: <C extends CastChannel>(channel: C, ...args: CastArgs<C>): void =>
    bridge().send(channel, ...args),

  /** 是否真的跑在 Electron 里。只在决定要不要显示"仅桌面端可用"一类文案时用 */
  get online(): boolean {
    return !!(window as unknown as { wuqiaoHost?: HostBridge }).wuqiaoHost
  },

  /** 窗口缩放。三件事（设级别、设倍率、读级别）收在一个命名空间里，避免和通道方法平铺混在一起 */
  zoom: {
    setLevel: (level: number): void => bridge().zoom.setLevel(level),
    setFactor: (factor: number): void => bridge().zoom.setFactor(factor),
    getLevel: (): number => bridge().zoom.getLevel(),
  },

  /** 用户主目录（正斜杠）。空串 = 拿不到，调用方据此走"不显示路径"的分支 */
  get homeDir(): string {
    return bridge().homeDir
  },
}
