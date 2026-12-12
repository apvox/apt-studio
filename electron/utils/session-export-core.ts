/**
 * 会话导出窄通道的**核心逻辑**（不含 Electron 接线）
 *
 * 新建。为什么把这几行单独抽出来、而不是就写在 controller 里：
 *   controller 直接 `import { dialog, ipcMain } from 'electron'`，
 *   在任何非 Electron 进程（比如验证脚本、单测）里一 import 就炸，
 *   于是「取消该回什么、写失败该回什么」这几条**最该被验证**的语义
 *   只能靠肉眼看代码 —— 而这个仓库里已经有过"看着对、实际没跑过"的教训。
 *
 *   抽成 `handleSessionExportZip(dialog, options)` 之后，验证脚本可以塞一个假 dialog
 *   **真调这个函数**：走的是真 `fs.writeFile`、真返回值，只有对话框那一层是假的。
 *   余下真正没法在这里验的只剩「Electron 的保存框长什么样」—— 那个必须人在真应用里看。
 *
 * 路径授权说明见 controllers/session-controller.ts 顶部注释：
 * 用户自己选的路径就是授权，这里**不过 fs-controller 的目录白名单**。
 */
import { writeFileAtomic } from './atomic-write'
import { sanitizeDefaultFileName } from './save-dialog-name'

/** 弹保存框需要的最小能力（Electron 的 `dialog` 满足它，假的也能满足） */
export interface SaveDialogLike {
  showSaveDialog(options: {
    defaultPath?: string
    filters?: Array<{ name: string; extensions: string[] }>
  }): Promise<{ canceled: boolean; filePath?: string }>
}

export type SessionExportZipResult =
  | { ok: true; path: string }
  | { ok: false; canceled?: boolean; error?: string }

/**
 * @param saveDialog 弹框实现（真 Electron 传 `dialog`，验证脚本传假的）
 * @param options    `defaultFileName` 是预填名（会净化）；`base64` 是 ZIP 字节
 */
export async function handleSessionExportZip(
  saveDialog: SaveDialogLike,
  options: { defaultFileName: string; base64: string },
): Promise<SessionExportZipResult> {
  try {
    const defaultFileName = sanitizeDefaultFileName(String(options?.defaultFileName ?? ''))
    const base64 = String(options?.base64 ?? '')
    if (!base64) return { ok: false, error: '导出内容为空（没有收到 base64 数据）' }

    // ① 弹「保存文件」框。不显式传父窗口 —— Electron 默认挂到当前聚焦的那个窗口上，
    //    这里再用 BrowserWindow.getFocusedWindow() 取一次反而可能取到 null（焦点不在任何窗口时）。
    const result = await saveDialog.showSaveDialog({
      defaultPath: defaultFileName,
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    })
    if (result.canceled || !result.filePath) return { ok: false, canceled: true }

    const targetPath = result.filePath
    // ② 落盘。base64 解回 Buffer —— 二进制经字符串搬会被改坏（ZIP 里有大量 0x80 以上的字节）。
    //    走临时文件 + rename：写到一半被杀不会留下半截 ZIP。
    try {
      const buffer = Buffer.from(base64, 'base64')
      await writeFileAtomic(targetPath, buffer)
    } catch (writeError) {
      return { ok: false, error: String(writeError) }
    }
    return { ok: true, path: targetPath }
  } catch (error) {
    return { ok: false, error: String(error) }
  }
}
