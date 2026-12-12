/**
 * 系统对话框。
 *
 * 对话框集中在主进程，是因为渲染层读不了桌面文件系统：用户在框里点选什么，
 * 只有主进程知道。这里只做"弹框 + 把选到的路径交出去"，不替调用方决定后续动作。
 *
 * 文件过滤器由调用方给，但键只认 name/extensions 两项——不给渲染层直接改对话框行为的机会。
 */
import { BrowserWindow, dialog } from 'electron'
import { rememberUserApprovedDir } from './fs-controller'
import type { HandlerTable } from '../ipc/route'

export const dialogRoutes: HandlerTable = {
  'dialog:open-file': async ([options]) => {
    // 挂在当前获得焦点的窗口上；没有窗口（例如托盘态）就当作取消，不要弹一个没有父窗的框
    const win = BrowserWindow.getFocusedWindow()
    if (!win) return []
    const picked = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: options?.filters,
    })
    return picked.canceled ? [] : picked.filePaths
  },

  /**
   * 选一个目录（新建书的落点、导出目标）。
   * 用户点确定这个动作本身就是授权：记下来放行，导出到桌面/下载才写得进去。
   * 这不是"放宽白名单"——白名单只收程序自己发起的路径，用户亲手选的路径是另一回事。
   */
  'dialog:select-folder': async () => {
    const picked = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: '选择项目保存位置',
    })
    if (picked.canceled || picked.filePaths.length === 0) return null
    rememberUserApprovedDir(picked.filePaths[0])
    return picked.filePaths[0]
  },
}
