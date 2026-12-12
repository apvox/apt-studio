/**
 * 保存对话框预填文件名的净化工具
 *
 * 新建。单独成文件不是为了好看，是为了**能被验证脚本直接 import**：
 *   实现放在 `controllers/session-controller.ts` 里的话，验证脚本一 import 就会
 *   连带加载 electron 模块，`dialog` 拿不到真实实现，脚本当场起不来。
 *   抽出来之后 `scripts/verify-session-export.mts` 可以真跑这个函数（不是复述它的行为）。
 */

/**
 * 清掉 `defaultPath` 里的非法文件名字符，返回一个能安全喂给
 * `dialog.showSaveDialog({ defaultPath })` 的文件名。
 *
 * 为什么需要：会话标题是人写的，实测存在「验证：会话导出 / 斜杠与空格」这种带 `/` 的标题。
 * `defaultPath` 里带 `/`（或 Windows 的 `\`）会被当成**路径分隔符** ——
 * 保存框打开的目录和预填的名字都会歪掉。
 *
 * 规则本体在 `src/shared/file-name.ts`（导出、会话归档、保存框共用一份）：
 * 那边除了非法字符，还处理了**结尾的点/空格**和 Windows 保留设备名（`CON.zip` 之类），
 * 这里再手写一遍就迟早只剩一半规则。
 *
 * 清完什么都不剩时（标题本来就是一串斜杠）退回 `WuQiao会话.zip` ——
 * 绝不把空字符串递给保存框。
 */
import { sanitizeFileStem } from '../../src/shared/file-name'

export function sanitizeDefaultFileName(raw: string): string {
  return sanitizeFileStem(raw, 'WuQiao会话.zip')
}
