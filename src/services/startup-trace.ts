/**
 * 渲染层启动打点（测量专用，默认关闭）。
 *
 * 开关不由渲染层自己读环境变量：主进程把 `?trace=1`（以及待开书目）写进页面
 * 地址，这里只看 URL 参数。没有这个标记时所有函数为空操作——不调
 * `performance.mark`、不发请求、不碰业务状态，普通浏览路径行为不变。
 */

// 测试环境（node 环境、无 DOM）下没有 window.location；此时按未开启处理
const search = typeof window !== 'undefined' && window.location ? window.location.search : ''
const params = new URLSearchParams(search)
const TRACE = params.get('trace') === '1'

/** 测量是否开启 */
export function traceActive(): boolean {
  return TRACE
}

/** 记一条渲染层打点。关闭时直接返回 */
export function traceMark(name: string): void {
  if (!TRACE) return
  performance.mark(name)
}

/** 测量期指定要自动打开的书目录；非测量期返回 null */
export function traceBookPath(): string | null {
  if (!TRACE) return null
  return params.get('book')
}

/** 是否走自动开书路径（配合 traceBookPath 使用） */
export function traceAutoOpen(): boolean {
  return TRACE && params.get('autoopen') === '1'
}

/**
 * 等两帧再回调：先让当前提交的 DOM 完成布局，再让浏览器画出这一帧。
 * 「可交互」打点因此落在画面真正出来之后，而不是 React 刚提交的那一瞬。
 */
export function afterTwoFrames(callback: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(callback))
}
