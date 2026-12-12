/**
 * terminal-service.ts — 底部「命令」面板的 PTY 终端后端。
 *
 * 交互式 shell 需要真 TTY：颜色、readline、vim/less、Ctrl+C、SIGWINCH。
 * child_process 只能跑一条命令看输出，不是命令提示符。
 *
 * node-pty 1.1.0 带 win32-x64 预编译，纯 N-API，跨 Node/Electron ABI 稳定，
 * 不需要编译器。pnpm 的 "Ignored build scripts: node-pty" 警告可忽略，
 * 预编译文件已经在包里。
 *
 * 安全边界：此模块允许渲染进程执行任意 shell 命令，前提是渲染进程运行本应用代码。
 * 若将来加载第三方网页内容，必须加白名单或关闭该通道。
 */
import { ipcMain, BrowserWindow } from 'electron'
import { createRequire } from 'node:module'
import { execSync } from 'node:child_process'
import * as os from 'node:os'
import * as fs from 'node:fs'

// 原生模块必须经 createRequire 加载：主进程被打包为 ESM（file://），
// 直接 require 会被改写；node-pty 内部还会 require('events')，ESM 下没有 require。
// 这个问题只在真实启动时暴露：tsc、vite build、普通 node require 都能通过。
// database.ts 加载 better-sqlite3 同理。
const require = createRequire(__filename)

let pty: typeof import('node-pty') | null = null
function loadPty(): typeof import('node-pty') | null {
  if (pty) return pty
  try {
    pty = require('node-pty') as typeof import('node-pty')
    return pty
  } catch (e) {
    console.error('[WuQiao Terminal] node-pty 加载失败（终端不可用）:', e)
    return null
  }
}

interface TermSession {
  id: string
  proc: import('node-pty').IPty
  webContentsId: number
}

const sessions = new Map<string, TermSession>()
let seq = 0

/** 默认 shell：优先 PowerShell 7（pwsh），退回 Windows PowerShell，最后 cmd */
function defaultShell(): string {
  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe',
    ]
    for (const c of candidates) if (fs.existsSync(c)) return c
    return process.env.COMSPEC || 'powershell.exe'
  }
  return process.env.SHELL || '/bin/bash'
}

/**
 * 给子进程一个干净的环境。
 * 必须删掉 ELECTRON_RUN_AS_NODE：Electron 主进程会给子进程设这个变量，
 * 带着它启动的 shell 里的 node 会退化成"纯 Node 模式"（没有 Electron API），
 * 用户在终端里跑 node 脚本时会诡异失败。这是 Electron 已知坑。
 */
function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    if (k === 'ELECTRON_RUN_AS_NODE') continue
    env[k] = v
  }
  env.TERM = 'xterm-256color'
  return env
}

/**
 * 关掉一个终端会话。
 *
 * `proc.kill()` 对活着的 shell 有效，对已退出的也安全，但只杀 shell 本身：
 * 用户起的 dev server / 长构建会留在系统里。Windows 上优先 `taskkill /T`
 * 连树杀，拿不到 PID 时才用 `proc.kill()`。
 *
 * node-pty 的 kill 在 Windows 会 spawn 辅助脚本 AttachConsole，拿不到控制台
 * 会向 stderr 打堆栈。taskkill 绕过该路径，也避免噪音。
 */
function disposeSession(id: string): void {
  const s = sessions.get(id)
  if (!s) return
  sessions.delete(id)
  if (process.platform === 'win32') {
    try {
      execSync(`taskkill /PID ${s.proc.pid} /T /F`, { stdio: 'ignore' })
      return
    } catch { /* 进程可能已退出——落到下面的兜底 */ }
  }
  try { s.proc.kill() } catch { /* 已经没了 */ }
}

export function disposeAllTerminals(): void {
  for (const id of [...sessions.keys()]) disposeSession(id)
}

export function registerTerminalHandlers(): void {
  /**
   * 只认**主窗口顶层页面**发来的请求。
   *
   * preload 在顶层 frame 上跑，页面里再嵌 iframe（将来接个预览、帮助页、第三方面板）
   * 时，那个子 frame 的脚本虽然拿不到 preload 的对象，但只要有任何一条通路漏过去，
   * 一个 iframe 就等于一个 shell。这一条是成本最低的兜底：不是顶层就不办。
   */
  const denyNonTopFrame = (event: Electron.IpcMainInvokeEvent): { success: false; error: string } | null => {
    if (event.senderFrame && event.senderFrame !== event.sender.mainFrame) {
      console.warn('[WuQiao Terminal] 拒绝非顶层页面调用的终端通道')
      return { success: false, error: '终端通道只接受主窗口顶层页面的调用' }
    }
    return null
  }

  ipcMain.handle('terminal:create', (event, opts?: { cwd?: string; cols?: number; rows?: number }) => {
    const denied = denyNonTopFrame(event)
    if (denied) return denied
    const mod = loadPty()
    if (!mod) {
      return { success: false, error: 'node-pty 不可用（可能是打包时没解包 node_modules/node-pty）' }
    }

    const id = `term-${++seq}`
    // cwd 校验：只在目录确实存在时采用，否则退回用户主目录
    let cwd = opts?.cwd && fs.existsSync(opts.cwd) ? opts.cwd : os.homedir()
    try {
      if (!fs.statSync(cwd).isDirectory()) cwd = os.homedir()
    } catch { cwd = os.homedir() }

    let proc: import('node-pty').IPty
    try {
      proc = mod.spawn(defaultShell(), [], {
        name: 'xterm-256color',
        cols: Math.max(20, opts?.cols ?? 80),
        rows: Math.max(5, opts?.rows ?? 24),
        cwd,
        env: shellEnv(),
        // ConPTY 是 Windows 上的现代伪终端实现，node-pty 默认就会用；
        // 这里不设 useConpty 让它在老系统上自动退回 winpty。
      })
    } catch (e) {
      console.error('[WuQiao Terminal] spawn 失败:', e)
      return { success: false, error: `启动 shell 失败：${e instanceof Error ? e.message : String(e)}` }
    }

    const webContentsId = event.sender.id
    sessions.set(id, { id, proc, webContentsId })

    // 输出 → 渲染进程。发原始字符串（含 ANSI 转义），由 xterm 解析渲染。
    proc.onData((data: string) => {
      const wc = BrowserWindow.getAllWindows().find(w => w.webContents.id === webContentsId)
      if (wc && !wc.isDestroyed()) wc.webContents.send('terminal:data', { id, data })
    })

    proc.onExit(({ exitCode }) => {
      const wc = BrowserWindow.getAllWindows().find(w => w.webContents.id === webContentsId)
      if (wc && !wc.isDestroyed()) wc.webContents.send('terminal:exit', { id, exitCode })
      sessions.delete(id)
    })

    return { success: true, id, shell: defaultShell(), cwd }
  })

  /**
   * 终端会话归属于创建它的那个 webContents。
   * 只挡非顶层 frame 还不够：同一进程里再开一个窗口（未来的多窗口），
   * 那边的脚本只要拿到 term-id 就能往这个窗口的 shell 里打字。
   * 拿 id 当凭证是不够的，得对着创建者核对。
   */
  const foreignSession = (event: Electron.IpcMainInvokeEvent, id: string): boolean => {
    const s = sessions.get(id)
    return !!s && s.webContentsId !== event.sender.id
  }

  ipcMain.handle('terminal:write', (event, id: string, data: string) => {
    const denied = denyNonTopFrame(event)
    if (denied) return denied
    if (foreignSession(event, id)) return { success: false, error: '终端不属于当前窗口' }
    const s = sessions.get(id)
    if (!s) return { success: false, error: '终端不存在' }
    try { s.proc.write(data); return { success: true } } catch (e) {
      return { success: false, error: String(e) }
    }
  })

  ipcMain.handle('terminal:resize', (event, id: string, cols: number, rows: number) => {
    const denied = denyNonTopFrame(event)
    if (denied) return { success: false }
    if (foreignSession(event, id)) return { success: false }
    const s = sessions.get(id)
    if (!s) return { success: false }
    try {
      s.proc.resize(Math.max(20, Math.floor(cols)), Math.max(5, Math.floor(rows)))
      return { success: true }
    } catch { return { success: false } }
  })

  ipcMain.handle('terminal:dispose', (event, id: string) => {
    if (denyNonTopFrame(event)) return { success: false }
    if (foreignSession(event, id)) return { success: false }
    disposeSession(id)
    return { success: true }
  })

}
