/**
 * volume-numeral — 卷号的中文数字 ↔ 阿拉伯数字（渲染侧唯一实现）。
 *
 * 为什么需要：`.wuqiao-trash` 那边用时间戳，卷这边用的是**中文数字**——
 * 卷纲里写的是 `## 第二卷《长夜》（第31-60章）`，而界面要拿它做两件事：
 *   ① 新建卷时预览「这一卷会写成第几卷」（阿拉伯 → 中文）
 *   ② 目录树里按卷号排序 / 算下一卷（中文 → 阿拉伯）
 * 主进程 `volume:create` 里也有一份同样的换算（它要拼标题）——
 * 两边必须给出同一个答案，否则"预览是第五卷、写进去是第四卷"。
 * 规则：一–九十九；超过九十九或解析失败一律回 0 / 原样字符串，不猜。
 */

const CN_DIGITS = '一二三四五六七八九'

/** 1–99 → 中文数字（十一 / 二十 / 二十三）；其它值返回字符串本身 */
export function numToCn(n: number): string {
  if (!Number.isFinite(n) || n < 1) return ''
  if (n > 99) return String(n)
  if (n < 10) return CN_DIGITS[n - 1]
  const tens = Math.floor(n / 10)
  const ones = n % 10
  return `${tens === 1 ? '' : CN_DIGITS[tens - 1]}十${ones ? CN_DIGITS[ones - 1] : ''}`
}

/** 中文数字（一–九十九）→ number；认不出返回 0 */
export function cnToNum(s: string): number {
  const t = s.trim()
  if (/^\d+$/.test(t)) return Number(t)
  const m = t.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/)
  if (m) {
    const tens = m[1] ? CN_DIGITS.indexOf(m[1]) + 1 : 1
    const ones = m[2] ? CN_DIGITS.indexOf(m[2]) + 1 : 0
    return tens * 10 + ones
  }
  if (/^[一二三四五六七八九]$/.test(t)) return CN_DIGITS.indexOf(t) + 1
  return 0
}

/** 「第一卷」→ 1；「第12卷」→ 12；不是卷标题 → 0 */
export function volumeHeadingNum(title: string): number {
  const m = title.trim().match(/^第([一二三四五六七八九十]+|\d+)卷$/)
  return m ? cnToNum(m[1]) : 0
}
