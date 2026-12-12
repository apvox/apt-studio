/**
 * wuqiao-ipc.ts — 助手引擎 IPC handlers（Electron main）
 *
 * 注册：wuqiao:start / wuqiao:stop / wuqiao:get-port
 * 名字是历史遗留（早期真起过 wuqiao serve），现在三个通道里跑的都是原生引擎。
 *
 * start 失败时**不吞异常也不换引擎**：把原因原样回给渲染层，
 *   由它把「引擎起不来」摊给用户看。原生引擎起不来是我们的 bug，不是要兜的场景。
 */
import { ipcMain } from 'electron'
import { startWuQiaoServe, stopWuQiaoServe, getServePort } from './wuqiao-manager'
import { getApiToken } from './agent-api'

export function registerWuQiaoIpc(): void {
  ipcMain.handle('wuqiao:start', async (_event, projectPath: string) => {
    try {
      const result = await startWuQiaoServe(projectPath)
      return { ok: true, port: result.port }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      console.error('[engine] 原生引擎启动失败：', e)
      return { ok: false, error }
    }
  })

  ipcMain.handle('wuqiao:stop', async () => {
    await stopWuQiaoServe()
    return { ok: true }
  })

  ipcMain.handle('wuqiao:get-port', () => {
    const port = getServePort()
    return port
  })

  /* 引擎 HTTP 是 127.0.0.1 上的真实服务，同机任何进程都能连。
   * 不给凭据就等于「谁都能以用户身份写文件 / 改权限 / 删会话」，
   * 所以渲染层每个请求都带这个 token（与 Agent API 共用同一个文件）。 */
  ipcMain.handle('wuqiao:get-token', () => getApiToken())
}
