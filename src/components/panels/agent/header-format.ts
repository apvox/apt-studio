/**
 * 头部标题/时间的纯格式化函数。
 * 从 AgentHeader 抽出：不碰 store、不碰 DOM，字符串进字符串出。
 */

/** 标题字数预算：够认出是哪次对话，又给后面的时间戳留出位置 */
const TITLE_MAX_CHARS = 14

/**
 * 标题截断。
 * 用 JS 数字符而不是 CSS 的 `ch` 单位：`ch` 是字符 "0" 的宽度，
 *    而**一个中文字≈2ch** —— 用 `ch` 算会少显示一半（14ch 只够 7 个中文字）。
 *    中英混排时 `ch` 更不准。**数字符是唯一可预测的做法。**
 */
export function shortTitle(t: string): string {
  if (!t) return '新对话'
  return t.length > TITLE_MAX_CHARS ? t.slice(0, TITLE_MAX_CHARS) + '…' : t
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/**
 * 创建时间的短格式（"这是哪一次"最可靠的指纹）。
 * 用 `createdAt` **不用** `updatedAt`：后者每次发消息都变，当身份用会漂。
 * 同年只显示 `月/日 时:分`；跨年补上年份 —— 免得去年的对话和今年的看起来一样。
 */
export function shortStamp(ms: number): string {
  const d = new Date(ms)
  const md = `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  const now = new Date()
  return d.getFullYear() === now.getFullYear() ? md : `${String(d.getFullYear()).slice(2)}/${md}`
}
