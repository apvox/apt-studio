/**
 * 主窗口：创建、导航守卫、关窗握手。
 *
 * 这几件事放在一起，是因为它们围绕同一个对象、共享同一份状态（窗口引用、
 * 是否已确认落盘）。散到 main.ts 里的后果是 main.ts 变成"什么都碰一点"，
 * 而真正的窗口语义（哪些导航该拦、关窗为什么要等回执）没人看得清。
 *
 * 关窗握手（`app:before-close` → 渲染层落盘 → `window:close-ready`）不是流程装饰：
 * 编辑器正文是防抖写盘的，直接把窗口销毁会吞掉最后一批内容。
 */
import { app, BrowserWindow, shell } from 'electron'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isInsideDir } from './utils/config-utils'
import type { CastTable, HandlerTable } from './ipc/route'
import { startTraceCollection, traceMark, traceQuery } from './startup-trace'

/** 渲染层迟迟不回执时等多久。超时会记一条日志再关——用户已经点了关闭，不能一直挂着 */
const FLUSH_TIMEOUT_MS = 5000

export const devServerUrl: string | undefined = process.env['VITE_DEV_SERVER_URL']

function installRoot(): string {
  return process.env.APP_ROOT || app.getAppPath()
}

export function rendererDist(): string {
  return path.join(installRoot(), 'dist')
}

let mainWindow: BrowserWindow | null = null
let flushPending = false
let closeConfirmed = false

export function getMainWindow(): BrowserWindow | null {
  return mainWindow
}

export function markCloseConfirmed(): void {
  closeConfirmed = true
}

/** 所有窗口都没了：清掉引用，避免后续拿到已销毁的窗口 */
export function forgetMainWindow(): void {
  mainWindow = null
}

/**
 * 窗口只允许停在应用自己的页面上。
 *
 * preload 是跟着导航走的：窗口一旦加载外部页面，那个页面就能调用 preload 暴露的全部通道
 * （含开本地 shell 的那条）。`contextIsolation` 拦不住它——它管的是"页面拿不到 preload
 * 之外的东西"，不管"preload 跟着谁一起跑"。所以导航白名单必须和通道白名单一起存在。
 */
function isAppUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (devServerUrl) return url.origin === new URL(devServerUrl).origin
    if (url.protocol !== 'file:') return false
    return isInsideDir(fileURLToPath(url), rendererDist(), { allowSelf: true })
  } catch {
    return false
  }
}

function installWindowGuards(target: BrowserWindow): void {
  const contents = target.webContents

  // ① 页面内导航（location 赋值、被注入的跳转、拖进来的链接）
  contents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return
    event.preventDefault()
    console.warn('[security] 已拦截窗口导航:', url)
  })

  // ② window.open / target=_blank：本应用没有"新窗口"这种交互；外部网页交给系统浏览器，
  //    那边的进程不带 preload
  contents.setWindowOpenHandler(({ url }) => {
    try {
      const { protocol } = new URL(url)
      if (protocol === 'http:' || protocol === 'https:') void shell.openExternal(url)
      else console.warn('[security] 已拦截窗口打开:', url)
    } catch {
      console.warn('[security] 已拦截窗口打开:', url)
    }
    return { action: 'deny' }
  })

  // ③ <webview>：用不到，留着就是一块没人看守的攻击面
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

export function createMainWindow(): BrowserWindow {
  const icon = path.join(installRoot(), 'build', 'icon.png')
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: '无巧写作',
    icon,
    // macOS 用自定义标题栏；其他平台去掉原生边框，标题栏由界面自己画
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 10 } }
      : { frame: false }),
    backgroundColor: '#00000000',
    webPreferences: {
      // 与主进程产物同目录：构建把主进程打成 dist-electron/main.cjs，preload 就在它旁边
      preload: path.join(__dirname, 'preload.cjs'),
      // 不开 nodeIntegration、开 contextIsolation；sandbox 保持 Electron 默认（开）。
      // 沙箱里的 preload 拿到的 process 是裁剪过的，路径/环境判断一律回主进程做。
      nodeIntegration: false,
      contextIsolation: true,
    },
  })

  // 守卫要在第一次 loadURL 之前挂上，否则首次加载不在保护范围内
  installWindowGuards(win)

  if (process.platform === 'darwin') {
    app.dock?.setIcon(icon)
  }
  win.setMenuBarVisibility(false)

  win.on('close', (event) => {
    if (closeConfirmed) return
    event.preventDefault()
    if (flushPending) return
    flushPending = true
    win.webContents.send('app:before-close')
    setTimeout(() => {
      if (closeConfirmed) return
      console.error('[main] 关窗等待渲染层落盘超时，强制关闭')
      closeConfirmed = true
      win.close()
    }, FLUSH_TIMEOUT_MS)
  })

  // 首帧可见与页面加载完成：打点只在测量开关开启时落账，关闭时为空操作
  win.on('ready-to-show', () => traceMark('main:ready-to-show'))
  win.webContents.on('did-finish-load', () => {
    traceMark('main:did-finish-load')
    startTraceCollection(win)
  })

  /** 测量开关开启时，把 trace 标记与待开书目写进页面地址；关闭时原样返回 */
  const appendTraceQuery = (raw: string): string => {
    const query = traceQuery()
    if (Object.keys(query).length === 0) return raw
    const url = new URL(raw)
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
    return url.href
  }

  traceMark('main:window-created')
  traceMark('main:load-called')

  // 渲染层 console 只在 dev 转发：打包版转发会把正文、提示词跟着写进日志，
  // 以后把日志发给别人排查就等于顺手发了书稿。
  if (devServerUrl) {
    win.webContents.on('console-message', (event) => {
      console.log('[renderer]', event.message)
    })
    void win.loadURL(appendTraceQuery(devServerUrl))
  } else {
    const indexFile = path.join(rendererDist(), 'index.html')
    const query = traceQuery()
    if (Object.keys(query).length === 0) {
      void win.loadFile(indexFile)
    } else {
      const url = pathToFileURL(indexFile)
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
      void win.loadURL(url.href)
    }
  }

  mainWindow = win
  return win
}

/** 窗口控制通道。走路由表而非各自 ipcMain.on，理由见 electron/ipc/route.ts */
export const windowRoutes: HandlerTable = {
  'window:close-ready': () => {
    closeConfirmed = true
    flushPending = false
    // 等这一帧的 IPC 回完再关，否则渲染层可能收不到 handle 的返回值就被销毁
    setImmediate(() => mainWindow?.close())
    return true
  },
}

export const windowCasts: CastTable = {
  'window:minimize': () => mainWindow?.minimize(),
  'window:maximize': () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  },
  'window:close': () => mainWindow?.close(),
}
