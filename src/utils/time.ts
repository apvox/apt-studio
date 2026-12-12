/**
 * 按距现在的时长分档：不足 1 分钟记「刚刚」，其后依次按分钟、小时、天展示；
 * 满 7 天不再走相对档位，回落为短日期。
 */

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
/** 超过一周就不再用"几天前"，回落为短日期 */
const RELATIVE_WEEK_DAYS = 7

export function formatRelativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp
  const minutes = Math.floor(diff / MINUTE_MS)
  const hours = Math.floor(diff / HOUR_MS)
  const days = Math.floor(diff / DAY_MS)

  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes}分钟前`
  if (hours < 24) return `${hours}小时前`
  if (days < RELATIVE_WEEK_DAYS) return `${days}天前`
  return new Date(timestamp).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })
}

// 删掉 formatDate：全仓零调用（只有它自己的定义那一处命中）。
//   留着就是"看起来能用其实没人用"的噪音——真要用的时候一行 toLocaleString 就写完了。
