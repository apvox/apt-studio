/**
 * 字数格式化：全仓字数显示统一走这里。
 *
 * 规则：≥ 1 万用「万」（≥ 10 万取整，1–10 万保留一位），< 1 万用千分位，
 * 数字与「字」之间留一个空格。不用 `Intl.NumberFormat` 的 compact：
 * 它随 locale 输出「1.2万」或「12K」，中文需要固定的「万」单位。
 */

/** 把字数格式化成好读的字符串（不含「字」后缀，后缀由调用方决定放不放） */
export function formatCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0'
  const v = Math.floor(n)
  if (v >= 10000) {
    const w = v / 10000
    // 10 万以上不留小数（12.3 万够了，123.4 万没必要）；1~10 万留 1 位
    return w >= 10 ? `${Math.round(w)} 万` : `${w.toFixed(1)} 万`
  }
  return v.toLocaleString()
}

/** 带「字」后缀的完整写法（空格 + 字） */
export function formatWords(n: number): string {
  return `${formatCount(n)} 字`
}
