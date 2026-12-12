/**
 * 会话导出（「下载日志」菜单项）的落盘端，只提供 `session:export-zip` 一条通道。
 *
 * 这条通道的语义是「用户明确指定路径」：保存框里点确定这个动作本身就是授权，
 * 所以不走 fs-controller 的程序自选路径白名单——白名单是给"程序决定路径"的通道用的，
 * 两套语义混用只会二选一地坏掉。
 *
 * 落盘实现只在 `utils/session-export-core.ts` 一份：那里能塞假 dialog 真调函数做验证，
 * 控制器这里不内联拷贝，避免两份实现各自漂移。
 *
 * 返回语义：
 *   · 用户取消      → `{ ok:false, canceled:true }`，不带 error（取消不是失败，界面不提示）
 *   · 写盘/参数出错 → `{ ok:false, error }`
 *   · 成功          → `{ ok:true, path }`
 */
import { dialog } from 'electron'
import { handleSessionExportZip } from '../utils/session-export-core'
import type { HandlerTable } from '../ipc/route'

export const sessionRoutes: HandlerTable = {
  'session:export-zip': async ([options]) => handleSessionExportZip(dialog, options),
}
