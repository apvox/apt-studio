/**
 * 启动耗时打点（测量专用，默认关闭）。
 *
 * 开关只有一个：主进程环境变量 `WUQIAO_STARTUP_TRACE=1`。未开启时本模块导出的
 * 所有函数都是空操作——不记日志、不落文件、不给页面地址加任何参数，普通启动
 * 行为与以前一致。
 *
 * 打点分两层：
 *   · 主进程 marks：模块加载 / ready / IPC 挂载 / 窗口创建 / 加载调用 /
 *     首帧可见 / 页面加载完成，时间基准是进程创建时刻；
 *   · 渲染层 marks：主进程在 `did-finish-load` 之后短轮询 `executeJavaScript`
 *     只读 `performance` 条目，不新增任何 IPC 通道。
 */
import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

const ENABLED = process.env.WUQIAO_STARTUP_TRACE === '1'

/** 进程创建时刻：所有主进程分段都相对它计算。
 *  `getCreationTime` 是 Electron 内嵌 Node 提供的；纯 Node 下不存在时回退到模块加载时刻，
 *  测量实例始终跑在 Electron 里，回退路径只服务门禁脚本的静态加载。 */
function creationEpoch(): number {
  const fn = (process as unknown as { getCreationTime?: () => number | Date }).getCreationTime
  if (typeof fn === 'function') {
    const t = fn()
    const ms = t instanceof Date ? t.getTime() : t
    if (typeof ms === 'number' && ms > 0) return ms
  }
  return Date.now()
}
const t0 = new Date(creationEpoch())

interface TimedMark {
  name: string
  relMs: number
}

const mainMarks: TimedMark[] = [{ name: 'main:process-start', relMs: 0 }]

/** 渲染层必须等到的打点（书架路径） */
const SHELL_MARKS = [
  'renderer:module-start',
  'renderer:render-called',
  'renderer:app-mounted',
  'renderer:landing-mounted',
  'renderer:interactive-shell',
]

/** 自动开书路径额外要等的打点 */
const BOOK_MARKS = [
  'renderer:book-opened',
  'renderer:editor-mounted',
  'renderer:interactive-editor',
]

/** 轮询间隔与总上限：只读页面上的 performance 条目，不改页面状态 */
const POLL_INTERVAL_MS = 100
const COLLECT_LIMIT_MS = 12_000

export function traceEnabled(): boolean {
  return ENABLED
}

/** 记一条主进程打点。关闭时直接返回，不分配对象 */
export function traceMark(name: string): void {
  if (!ENABLED) return
  mainMarks.push({ name, relMs: Number((Date.now() - t0.getTime()).toFixed(2)) })
}

/**
 * 带给渲染层的页面查询参数。走 URL 而不是 IPC：测量期一次性传几个字符串，
 * 不值得为此在契约表里加通道。未开启时返回空对象。
 */
export function traceQuery(): Record<string, string> {
  if (!ENABLED) return {}
  const query: Record<string, string> = { trace: '1' }
  const book = (process.env.WUQIAO_TRACE_BOOK || '').trim()
  if (book) query.book = book
  if (process.env.WUQIAO_TRACE_AUTOOPEN === '1') query.autoopen = '1'
  return query
}

interface RendererMarkEntry {
  name: string
  startTime: number
}

interface RendererSnapshot {
  timeOrigin: number
  marks: RendererMarkEntry[]
}

/** 把渲染层条目换算成相对 t0 的毫秒；同一打点取最早一次 */
function alignRenderer(snapshot: RendererSnapshot | null): TimedMark[] {
  if (!snapshot) return []
  const earliest = new Map<string, number>()
  for (const mark of snapshot.marks) {
    const rel = snapshot.timeOrigin + mark.startTime - t0.getTime()
    const prev = earliest.get(mark.name)
    if (prev === undefined || rel < prev) earliest.set(mark.name, rel)
  }
  return [...earliest.entries()]
    .map(([name, relMs]) => ({ name, relMs: Number(relMs.toFixed(2)) }))
    .sort((a, b) => a.relMs - b.relMs)
}

function printTable(rows: TimedMark[]): void {
  console.log('[startup-trace] 分段表（相对进程创建时刻 t0，毫秒）')
  let prev = 0
  for (const row of rows) {
    const delta = Number((row.relMs - prev).toFixed(2))
    console.log(`  ${row.name.padEnd(34)} ${row.relMs.toFixed(2).padStart(10)}  (+${delta})`)
    prev = row.relMs
  }
}

async function finishTrace(
  snapshot: RendererSnapshot | null,
  expectBook: boolean,
): Promise<void> {
  const rendererMarks = alignRenderer(snapshot)
  const allRows = [...mainMarks, ...rendererMarks].sort((a, b) => a.relMs - b.relMs)

  const book = (process.env.WUQIAO_TRACE_BOOK || '').trim()
  const record = {
    meta: {
      t0: t0.toISOString(),
      collectedAt: new Date().toISOString(),
      expectBook,
      book: book || null,
    },
    main: mainMarks,
    renderer: rendererMarks,
  }

  let jsonPath = ''
  try {
    const dir = app.getPath('userData')
    fs.mkdirSync(dir, { recursive: true })
    const stamp = t0.toISOString().replace(/[:.]/g, '-')
    jsonPath = path.join(dir, `startup-trace-${stamp}.json`)
    fs.writeFileSync(jsonPath, JSON.stringify(record, null, 2), 'utf-8')
  } catch (error) {
    console.error('[startup-trace] 打点文件落盘失败:', error)
  }

  printTable(allRows)
  if (jsonPath) console.log(`[startup-trace] DONE ${jsonPath}`)

  /* 测量实例：收集完就走正常退出流程，交给 before-quit 做子进程与库清理。
     不在这里强杀窗口；脚本侧等进程退出即可。 */
  setTimeout(() => {
    app.quit()
  }, 300).unref?.()
}

/**
 * 在 `did-finish-load` 之后启动短轮询。轮询只读页面上的 performance 条目，
 * 不调用页面里的任何业务函数；等齐期望打点或到上限就落盘收尾。
 */
export function startTraceCollection(win: BrowserWindow): void {
  if (!ENABLED) return

  const expectBook = Boolean((process.env.WUQIAO_TRACE_BOOK || '').trim())
  const wanted = new Set(expectBook ? [...SHELL_MARKS, ...BOOK_MARKS] : SHELL_MARKS)
  const started = Date.now()
  let snapshot: RendererSnapshot | null = null

  const timer = setInterval(() => {
    void (async () => {
      try {
        const raw = await win.webContents.executeJavaScript(
          'JSON.stringify({ timeOrigin: performance.timeOrigin, marks: performance.getEntriesByType("mark").map(m => ({ name: m.name, startTime: m.startTime })) })',
        )
        if (typeof raw === 'string') snapshot = JSON.parse(raw) as RendererSnapshot
      } catch {
        // 页面脚本还没跑起来，下一轮再读
      }

      const names = new Set((snapshot?.marks || []).map(m => m.name))
      const ready = [...wanted].every(name => names.has(name))
      const timedOut = Date.now() - started > COLLECT_LIMIT_MS
      if (!ready && !timedOut) return

      clearInterval(timer)
      await finishTrace(snapshot, expectBook)
    })()
  }, POLL_INTERVAL_MS)
}
