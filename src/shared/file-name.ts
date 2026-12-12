/**
 * 导出/落盘文件名的净化 —— 主进程与渲染进程共用同一份。
 *
 * 为什么要有这一份：导出（合并 md / txt / 分章目录 / EPUB / 会话归档）三处
 * 各自写过一遍 `replace(/[<>:"/\\|?*]/g, '_')`，但都漏了 Windows 的**保留设备名**。
 * `CON.md` / `NUL.txt` / `COM1.md` 在资源管理器里是设备，不是文件：
 * 落盘会失败或落到空设备上，用户看到的是"导出成功但没有文件"。
 * 书名、章名来自用户输入，完全可能就叫这些。
 *
 * 判据（Windows 文件名规则）：
 *   · 非法字符 `< > : " / \ | ? *` 与控制字符 → 下划线
 *   · 结尾的点和空格会被系统吞掉 → 去掉（否则 `第1章.` 和 `第1章` 打起来）
 *   · 主干（第一个点之前）命中保留名 → 前面加 `_`（`CON.md` → `_CON.md`）
 */

/** Windows 保留设备名（不区分大小写；带扩展名时同样保留，`CON.md` 也非法） */
const RESERVED_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** 把任意文本压成可落盘的文件名主干（不含扩展名）；空结果 / 只剩分隔符时用 fallback 顶上 */
export function sanitizeFileStem(raw: string, fallback = 'export'): string {
  const cleaned = String(raw ?? '')
    // eslint-disable-next-line no-control-regex -- 文件名需要过滤控制字符
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  /* 整串都是非法字符（`///`、`***`）时得到的是 `___` 这种没有意义的名字，
     继续往下写就是一堆下划线文件——退回 fallback，至少能认出来是谁的 */
  const base = cleaned.replace(/_/g, '').length > 0 ? cleaned : fallback
  return RESERVED_DEVICE.test(base.split('.')[0]) ? `_${base}` : base
}

/** 文件名（可带扩展名）里是否含 Windows 保留设备名主干 */
export function isReservedDeviceName(name: string): boolean {
  const stem = String(name ?? '').split('.')[0].trim()
  return RESERVED_DEVICE.test(stem)
}
