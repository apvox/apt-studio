/**
 * 主进程入口：只做"进程级"的事——单实例、命令行开关、日志、启动顺序、退出清理。
 *
 * 窗口本身的创建/守卫/关窗握手在 app-window.ts，通道的挂载在 ipc-handlers.ts，
 * 这里不再出现任何一条具体的 ipc 通道。入口文件的长度因此可以直接当"启动流程"读：
 * 从上往下就是一次冷启动发生的顺序。
 */
import { app, BrowserWindow, Menu, crashReporter, session } from 'electron'
import path from 'node:path'
import { execSync } from 'node:child_process'

import { installFileLogger } from './utils/app-log'
import { installCrashGuards } from './utils/crash-guard'
import {
  createMainWindow,
  forgetMainWindow,
  getMainWindow,
  markCloseConfirmed,
  windowCasts,
  windowRoutes,
} from './app-window'
import { mountIpc } from './ipc-handlers'
import { registerWuQiaoIpc } from './wuqiao-ipc'
import {
  bootstrapWuQiaoConfig,
  cancelPendingServeRestart,
  ensureWuQiaoConfig,
  stopWuQiaoServe,
} from './wuqiao-manager'
import { getBooksRoot } from './utils/config-utils'
import { startAgentAPI, stopAgentAPI } from './agent-api'
import { closeProjectDatabase } from './database'
import { disposeAllTerminals } from './terminal-service'
import { mountCast, mountInvoke } from './ipc/route'
import { traceMark } from './startup-trace'

// 模块体执行到这里：import 已经求值完，记一条主进程打点（开关关闭时为空操作）
traceMark('main:module-loaded')

// ── 进程级开关（必须在 ready 之前设置） ────────────────────────

// 单实例：第二个实例直接退出并聚焦已有窗口，避免"运行中再双击"开出两份互相抢文件的应用
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = getMainWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
}

// IDE 场景不需要磁盘缓存：既省 IO，也躲开 Windows 上缓存目录权限/损坏引发的一类启动失败
app.commandLine.appendSwitch('disk-cache-size', '0')

// Windows 上 GPU 着色器/程序缓存的权限错误会打断创建窗口。
// 这两条以前写在 whenReady() 里：那时 GPU 进程已经带着默认开关起来了，
//   再 appendSwitch 只影响"以后"的进程，等于没关。进程级开关必须在 ready 之前。
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
  app.commandLine.appendSwitch('disable-gpu-program-cache')
}

// file:// 下的 ES Module 会被 CORS 拦住（表现为打包版白屏、脚本根本不执行）
app.commandLine.appendSwitch('allow-file-access-from-files')

// 不要关 GPU 合成（`disable-gpu-compositing`），也不要整体 disableHardwareAcceleration：
// 前者把所有 transform/opacity 动画和整页 View Transition 快照压回 CPU，动效会一格一格跳
// （主题切换最明显，单帧可到 100ms）；后者会让窗口停在旧帧、界面不刷新。
// GPU 侧要防的是缓存损坏（Windows 上的权限/坏文件会让 GPU 进程反复崩），那两条缓存开关
// 在 app ready 前按下文 win32 分支关掉即可，与合成无关。

// 远程调试端口只在未打包、且显式打开时启用：
// CDP 是免鉴权的调试口，谁连上谁能驱动这个窗口，打包版里不能留这种开关
if (!app.isPackaged && process.env.WUQIAO_DEBUG_CDP === '1') {
  app.commandLine.appendSwitch('remote-debugging-port', '9222')
}

// Windows 控制台默认代码页会让中文日志变成乱码，也影响子进程终端的输出
if (process.platform === 'win32') {
  try {
    execSync('chcp 65001', { stdio: 'ignore' })
    process.stdout?.setDefaultEncoding('utf-8')
    process.stderr?.setDefaultEncoding('utf-8')
  } catch {
    // 改不了代码页不影响功能，只是控制台里中文可能花
  }
}

// 安装根与渲染产物位置：主进程产物在 dist-electron 下，安装根是它的上一级
process.env.APP_ROOT = path.join(path.dirname(__filename), '..')
const devServerUrl = process.env['VITE_DEV_SERVER_URL']
process.env.VITE_PUBLIC = devServerUrl
  ? path.join(process.env.APP_ROOT, 'public')
  : path.join(process.env.APP_ROOT, 'dist')

installFileLogger(path.join(app.getPath('userData'), 'wuqiao-app.log'))
// 日志装好之后再装崩溃兜底：兜底本身也走 console.error，才能落到同一个日志文件
installCrashGuards()

// 任务栏归组与通知要 AppUserModelID，否则通知挂在 electron 名下、显示名也不对；
// 与 electron-builder 的 appId 保持一致
if (process.platform === 'win32') app.setAppUserModelId('com.aptstudio.desktop')

// 崩溃转储只留本机、不上传：没有自建上报端点，也不该把用户的写作数据发给第三方
try {
  crashReporter.start({ uploadToServer: false, productName: 'Apt Studio' })
} catch (error) {
  console.warn('[WuQiao] 崩溃转储未启用:', error)
}

// Chromium 默认缓存路径在部分 Windows 安装上有权限问题，指到 userData 下
try {
  app.setPath('cache', path.join(app.getPath('userData'), 'vcache'))
} catch {
  // 设不进去就用默认路径，不是致命问题
}

// ── 窗口生命周期 ────────────────────────────────────────────────

app.on('window-all-closed', () => {
  forgetMainWindow()
  if (process.platform !== 'darwin') app.quit()
})

// macOS：所有窗口关掉后应用仍在，点 dock 图标要能把窗口再开出来
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
})

// ── 启动 ────────────────────────────────────────────────────────

void app.whenReady().then(() => {
  traceMark('main:ready')
  // 首次启动落地人设/技能/工具的完整能力；老用户的既有内容保持不变
  bootstrapWuQiaoConfig()
  // 启动即收敛 wuqiao.json：不等打开项目，否则已删掉的模型会一直躺在配置里
  try {
    ensureWuQiaoConfig()
  } catch {
    // 生成失败不阻塞启动，serve 启动前还会再试
  }
  // 书库位置一次性归位（改名前的旧目录搬到新目录）。放在启动而不是等用户点开书库，
  // 否则老用户会以为书全没了；搬不动时 getBooksRoot 自己退回旧目录，不丢书
  try {
    getBooksRoot()
  } catch (error) {
    console.warn('[WuQiao] 书库路径初始化失败:', error)
  }

  // 打包版去掉默认菜单省内存；开发/源码形态必须保留——默认菜单带着
  // DevTools(F12/Ctrl+Shift+I)、重载、缩放、退出的快捷键，去掉等于蒙着眼睛改代码
  if (app.isPackaged) Menu.setApplicationMenu(null)

  mountIpc()
  registerWuQiaoIpc()

  /* 浏览器权限默认一律拒绝：不需要摄像头、麦克风、通知、定位。
   * 唯一放行的是"往剪贴板写"——复制按钮走的是 navigator.clipboard.writeText，
   * Chromium 把它算成 clipboard-sanitized-write 权限；全拒的后果是点了复制没反应
   * （日志里会留下一条「已拒绝浏览器权限请求: clipboard-sanitized-write」）。
   * 只放写、不放读：读剪贴板等于能拿到用户从别处复制的东西，这个应用用不到。 */
  const WRITE_ONLY = new Set(['clipboard-sanitized-write'])
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    if (WRITE_ONLY.has(permission)) { callback(true); return }
    console.warn('[security] 已拒绝浏览器权限请求:', permission)
    callback(false)
  })
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => {
    if (WRITE_ONLY.has(permission)) return true
    console.warn('[security] 已拒绝浏览器权限检查:', permission)
    return false
  })

  mountInvoke('window', windowRoutes)
  mountCast('window', windowCasts)
  traceMark('main:ipc-mounted')

  createMainWindow()

  // Agent 的 HTTP 服务要回调渲染层，必须等窗口有了再启动
  startAgentAPI()
})

// ── 退出清理 ────────────────────────────────────────────────────
/*
 * Windows 上 spawn 的子进程不会随父进程退出（Electron 已知问题，实测约三成概率变孤儿），
 * 残留的 serve 进程会占住端口/文件锁，让下次启动直接失败。
 * 因此拦下默认退出 → 依次清理 → app.exit()：清理跑完之前进程不消失。
 */
let quitting = false
app.on('before-quit', (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  markCloseConfirmed()

  void (async () => {
    // 先撤掉待触发的 serve 重启：改完模型设置后 2.5 秒内退出的话，
    // 清理跑完之后那个定时器会把 serve 又拉起来，退出流程凭空多一个进程
    try {
      cancelPendingServeRestart()
    } catch {
      /* 清理尽力而为 */
    }
    // 每个开着的终端都是真的 shell 子进程，不收掉就会留 conhost/pwsh 在系统里
    try {
      disposeAllTerminals()
    } catch {
      /* 清理尽力而为 */
    }
    try {
      await stopWuQiaoServe()
    } catch {
      /* 清理尽力而为 */
    }
    // SQLite 用 WAL：主动关库才会做收尾与校验点，否则最近一批提交留在 -wal 里
    try {
      closeProjectDatabase()
    } catch {
      /* 清理尽力而为 */
    }
    try {
      stopAgentAPI()
    } catch {
      /* 清理尽力而为 */
    }
    app.exit(0)
  })()
})
