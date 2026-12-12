/**
 * 崩溃兜底：渲染进程挂掉 / 子进程挂掉 / 主进程未捕获异常。
 *
 * 为什么必须有：
 *   · 打包版把菜单去掉了，Ctrl+R 也没有——渲染进程（GPU 驱动、内存不足、V8 OOM）
 *     一旦 gone，用户看到的就是一个纯白窗口，除了强杀没有别的出路；
 *   · 主进程的 uncaughtException 在 Node 默认行为下直接退出，一次 try/catch 漏网
 *     就会把"正在写的书"一起带走，且日志里什么都留不下（进程已经没了）。
 *
 * 三条取舍：
 *   · 首次崩溃自动重载，连续崩溃（>=2 次）就停手，不把用户拖进崩溃-重载的死循环；
 *   · 不弹 dialog：崩溃瞬间弹模态框经常自己也是崩的，而日志已经写明原因；
 *   · 未捕获异常只记录不退出：主进程还活着，用户至少能保存当前章节。
 */
import { app, type WebContents } from 'electron'

/** 同一个 webContents 最多自动重载几次 */
const RELOAD_LIMIT = 2
/** 用 WeakMap 而不是数字：窗口关掉后计数器自然回收 */
const reloads = new WeakMap<WebContents, number>()

export function installCrashGuards(): void {
  app.on('render-process-gone', (_event, contents, details) => {
    const wc = contents as WebContents
    console.error(`[crash] 渲染进程退出：reason=${details.reason} exitCode=${details.exitCode}`)
    /* clean-exit 是正常关闭窗口，不该重载；其它原因（crashed/oom/killed）才救 */
    if (details.reason === 'clean-exit' || wc.isDestroyed()) return

    const count = reloads.get(wc) ?? 0
    if (count >= RELOAD_LIMIT) {
      console.error(`[crash] 渲染进程已连续崩溃 ${count} 次，停止自动重载（详见 wuqiao-app.log）`)
      return
    }
    reloads.set(wc, count + 1)
    try {
      wc.reload()
      console.warn(`[crash] 已自动重载渲染进程（第 ${count + 1} 次）`)
    } catch (error) {
      console.error('[crash] 自动重载失败:', error)
    }
  })

  /* GPU / 网络 / 工具进程崩掉不该整窗退出；记下来便于判断"白屏是不是 GPU 的锅" */
  app.on('child-process-gone', (_event, details) => {
    console.error(`[crash] 子进程退出：type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`)
  })

  process.on('uncaughtException', (error) => {
    console.error('[crash] 主进程未捕获异常:', error)
  })
  process.on('unhandledRejection', (reason) => {
    console.error('[crash] 主进程未处理的 Promise 拒绝:', reason)
  })
}
