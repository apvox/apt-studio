/**
 * TerminalPanel — 底部「命令」面板（真 PTY 终端）
 *
 * 新增。用 node-pty（主进程）+ xterm.js（渲染进程）。
 *
 * 为什么是真终端而不是"跑一条命令看输出"：
 *   用户要的是「命令提示符」。命令提示符就是交互式 shell——要有颜色、有 readline、
 *   能跑 vim/less、能 Ctrl+C 打断、能感知窗口尺寸变化。没有 TTY 这些东西全都没有，
 *   那就只是个输出框，不是命令提示符。
 *
 * 数据流：
 *   渲染 → host.invoke('terminal:write', id, data)     键盘输入
 *   主进程 PTY onData → 'terminal:data' → xterm.write()
 *   ResizeObserver → host.invoke('terminal:resize', …)  → PTY.resize()
 *
 * 生命周期：组件卸载时 dispose 掉 PTY（否则每切一次 tab 就多一个 shell 进程）。
 */
import { useEffect, useRef, useState, useCallback } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { host } from '../../services/ipc-client'
import { useProjectStore } from '../../stores/project-store'
import { useThemeStore, isThemeTransitionLocked, onThemeRendered } from '../../stores/theme-store'
import { Plus, Trash2, Loader2, AlertTriangle } from 'lucide-react'

/** 从主题变量里取颜色——终端配色跟着主题走，不然浅色主题下终端是块黑板 */
function readThemeColors(): { background: string; foreground: string; cursor: string; selection: string } {
  const css = getComputedStyle(document.documentElement)
  const pick = (name: string, fallback: string) => {
    const v = css.getPropertyValue(name).trim()
    return v || fallback
  }
  return {
    background: pick('--color-editor-bg', '#1e1e1e'),
    foreground: pick('--color-text', '#d4d4d4'),
    cursor: pick('--color-accent', '#4ec9b0'),
    selection: pick('--color-hover', 'rgba(128,128,128,0.3)'),
  }
}

export default function TerminalPanel() {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const idRef = useRef<string | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errMsg, setErrMsg] = useState('')
  const [resetKey, setResetKey] = useState(0)
  const projectPath = useProjectStore(s => s.currentProject?.path)
  /**
   * 修 bug：**换主题后终端配色不跟着变，要刷新才生效**。
   *
   * 根因：`theme: readThemeColors()` 只在**构造终端那一刻**读一次 CSS 变量，
   * 而 xterm 的 theme 是构造期配置 —— 之后 CSS 变量变它不会重读。
   *
   * 修法：订上主题的 `resolvedTheme`，一变就把新颜色**赋值给
   * `terminal.options.theme`**（xterm 支持运行时改 theme，会整块重绘）。
   * 订 `resolvedTheme` 而不是 `theme`：用户选 `system` 时真正生效的是解析后的那个，
   * 跟着系统深浅色切换也要重画。
   *
   * 重绘的**时机**是这次修的重点：xterm 改配色不是改个颜色变量，它会重建字形图集、
   * 把整个视口重画一遍。换主题时整窗正被 View Transition 的快照冻着（这段时间里用户
   * 看不到任何变化），在这段时间重画终端，等于把"冻住"的时长再加几毫秒到几十毫秒，
   * 体感就是"换主题顿一下"。所以换主题时不在 effect 里立刻重画，挂到结算回调上。
   */
  const applyTermTheme = useCallback(() => {
    const term = termRef.current
    if (term) term.options.theme = readThemeColors()
  }, [])

  useEffect(() => onThemeRendered(applyTermTheme), [applyTermTheme])

  const resolvedTheme = useThemeStore(s => s.resolvedTheme)
  useEffect(() => {
    // 正在换主题 → 交给上面的结算回调；否则等一帧再读（样式有微任务延迟，
    // 直接读会拿到旧值，而 rAF 里读会强制一次同步样式计算）。
    if (isThemeTransitionLocked()) return
    const raf = requestAnimationFrame(applyTermTheme)
    return () => cancelAnimationFrame(raf)
  }, [resolvedTheme, applyTermTheme])

  /** 新开一个 shell（也用于「重启终端」） */
  const bump = useCallback(() => setResetKey(k => k + 1), [])

  useEffect(() => {
    let disposed = false
    let offData: (() => void) | undefined
    let offExit: (() => void) | undefined
    const mount = hostRef.current
    if (!mount) return

    setStatus('loading')
    setErrMsg('')

    const term = new Terminal({
      fontFamily: 'Consolas, "Cascadia Mono", "JetBrains Mono", Menlo, monospace',
      fontSize: 12,
      lineHeight: 1.2,
      cursorBlink: true,
      // 让 xterm 自己按容器尺寸算 cols/rows；PTY 侧靠 resize 事件跟随
      allowProposedApi: true,
      scrollback: 5000,
      theme: readThemeColors(),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(mount)
    termRef.current = term
    fitRef.current = fit

    // open() 之后才有布局，fit 必须等一帧
    requestAnimationFrame(() => {
      try { fit.fit() } catch { /* 容器还没尺寸 */ }
    })

    // 声明放在 async IIFE 之前——它在 await 之后才被赋值，但清理函数要能引用到
    let cleanupRo: (() => void) | undefined

    void (async () => {
      const r = await host.invoke('terminal:create', {
        cwd: projectPath,
        cols: term.cols,
        rows: term.rows,
      }).catch((e: unknown) => ({ success: false as const, error: String(e) }))

      if (disposed) {
        // 竞态：create 还没回来组件就卸了 —— 把刚建出来的 shell 收掉，不然它会漏在后台
        if (r.success && r.id) void host.invoke('terminal:dispose', r.id)
        return
      }
      if (!r.success || !r.id) {
        setStatus('error')
        setErrMsg(r.error || '未知错误')
        return
      }
      idRef.current = r.id
      setStatus('ready')

      offData = host.on('terminal:data', (d) => {
        if (d.id === idRef.current) term.write(d.data)
      })
      offExit = host.on('terminal:exit', (d) => {
        if (d.id !== idRef.current) return
        term.write(`\r\n\x1b[2m[进程已退出，代码 ${d.exitCode}] 按「重启」开一个新 shell\x1b[0m\r\n`)
      })

      // 键盘 → PTY
      term.onData((data) => {
        if (idRef.current) void host.invoke('terminal:write', idRef.current, data)
      })

      // 尺寸 → PTY（PTY 收到 SIGWINCH 才会重排，否则 vim/进度条会错位）
      term.onResize(({ cols, rows }) => {
        if (idRef.current) void host.invoke('terminal:resize', idRef.current, cols, rows)
      })

      // 容器尺寸变化 → 重新 fit（防抖，拖窗口时不要每帧都打 IPC）
      let t: ReturnType<typeof setTimeout> | null = null
      const ro = new ResizeObserver(() => {
        if (t) clearTimeout(t)
        t = setTimeout(() => { try { fit.fit() } catch { /* 忽略 */ } }, 120)
      })
      ro.observe(mount)
      cleanupRo = () => { if (t) clearTimeout(t); ro.disconnect() }

      term.focus()
    })()

    return () => {
      disposed = true
      cleanupRo?.()
      offData?.()
      offExit?.()
      if (idRef.current) void host.invoke('terminal:dispose', idRef.current)
      idRef.current = null
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
  }, [resetKey, projectPath])

  return (
    <div className="h-full flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--color-editor-bg)' }}>
      {/* 工具条：标题 + 重启 */}
      <div
        className="flex items-center gap-2 px-3 min-h-7 flex-shrink-0 ui-caption"
        style={{ borderBottom: '1px solid var(--color-border)', color: 'var(--color-text-muted)' }}
      >
        {status === 'loading' && <Loader2 size={11} className="tool-spinner" />}
        {status === 'error' && <AlertTriangle size={11} style={{ color: 'var(--color-error, #ef4444)' }} />}
        <span>
          {status === 'loading' ? '正在启动 shell…'
            : status === 'error' ? `终端不可用：${errMsg}`
            : `命令 · ${projectPath ? projectPath.split(/[/\\]/).pop() : '主目录'}`}
        </span>
        <div className="flex-1" />
        <button
          onClick={bump}
          title="重启终端（关掉当前 shell 重开一个）"
          className="flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors"
          onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-hover)')}
          onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
        >
          <Trash2 size={11} /><span>重启</span>
        </button>
      </div>

      {/* xterm 挂载点。padding 放在这里、不放 xterm 内部——xterm 会按容器尺寸算列数 */}
      <div className="flex-1 min-h-0 relative">
        <div ref={hostRef} className="absolute inset-0 px-2 py-1" />
        {status === 'error' && (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 ui-label px-8 text-center"
            style={{ backgroundColor: 'var(--color-editor-bg)', color: 'var(--color-text-muted)' }}
          >
            <Plus size={18} style={{ opacity: 0.4 }} />
            <div>{errMsg}</div>
            <div style={{ opacity: 0.7 }}>
              如果是打包后的版本：确认 electron-builder.json5 的 asarUnpack 里有
              <code className="mx-1 px-1 rounded" style={{ backgroundColor: 'var(--color-hover)' }}>node_modules/node-pty/**</code>
              （原生模块在 asar 里加载不了）
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
