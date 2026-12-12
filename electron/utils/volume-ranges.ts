/**
 * 卷纲解析与排序工具（主进程）。
 *
 * 卷纲是作家自己写的 markdown：`## 第二卷《长夜》（第31-60章）`。
 * 这里只做三件事：
 *   1. 把标题解析成区间（判据必须和助手工具 novel-core.js 的 `volumeOf()` 一致）；
 *   2. 找章号轴上最靠前的缺口（新建卷默认填哪里）；
 *   3. 按区间顺序重编卷号（卷号是顺序标签，不是手写身份）。
 *
 * 为什么不把重排写进章节目录的显示层：`volumeOf()` 按文件顺序取第一个包含
 * 该章的卷，文件顺序和编号一旦分叉，AI 读到的卷就和作者看到的不一样。
 */

export interface ParsedVolume {
  title: string
  name: string
  from: number | null
  to: number | null
  head: string
  /** 标题行在全文里的起点（改 / 删卷要按位置改写，不重建整篇） */
  start: number
  /** 这一卷整块（标题 + 下面的说明正文）的结束位置 */
  end: number
  /** 标题行结束位置（换行符之前），只改标题行时用它 */
  headEnd: number
}

/**
 * 解析 `小说资料/卷纲.md` 的卷标题。
 *
 * 判据出处：`resources-extra/config/wuqiao/tools/novel-core.js` 的 `volumeOf()`
 *   - 标题行：`^#{2,3}[ \t]*(第[一二三四五六七八九十\d]+卷)…`（gm 模式）
 *   - 章号区间：`第\s*(\d+)\s*[-–~至]\s*(\d+)\s*章`
 * 逐字对齐，不多认一种写法：多认一种，界面就会显示出一卷 AI 读不到的卷，
 * 两个视角分叉比少显示更难查。要放宽格式，先改工具，再改这里。
 */
export function parseVolumeHeadings(text: string): ParsedVolume[] {
  if (!text.trim()) return []
  const heads = [...text.matchAll(/^#{2,3}[ \t]*(第[一二三四五六七八九十\d]+卷)[^\n]*/gm)]
  const out: ParsedVolume[] = []
  for (let i = 0; i < heads.length; i++) {
    const start = heads[i].index ?? 0
    const end = i + 1 < heads.length ? (heads[i + 1].index ?? text.length) : text.length
    const block = text.slice(start, end)
    const range = block.match(/第\s*(\d+)\s*[-–~至]\s*(\d+)\s*章/)
    const headLine = block.split('\n')[0].replace(/^#{2,3}[ \t]*/, '').trim()
    const nameMatch = headLine.match(/《([^》]*)》/)
    out.push({
      title: heads[i][1],
      name: nameMatch ? nameMatch[1].trim() : '',
      from: range ? Number(range[1]) : null,
      to: range ? Number(range[2]) : null,
      head: headLine,
      start,
      end,
      headEnd: (() => {
        const nl = block.indexOf('\n')
        return nl >= 0 ? start + nl : end
      })(),
    })
  }
  return out
}

/** 「二十一」→ 21；解析失败返回 0（只服务卷号，范围 1–99） */
export function cnNum(s: string): number {
  const digits: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (/^\d+$/.test(s)) return Number(s)
  const m = s.match(/^(?:([一二三四五六七八九])?十)?([一二三四五六七八九])?$/)
  if (!m) return 0
  const tens = m[1] ? digits[m[1]] : s.includes('十') ? 1 : 0
  const ones = m[2] ? digits[m[2]] : 0
  return tens * 10 + ones
}

/** 21 → 「二十一」；0 或 ≥100 返回阿拉伯数字 */
export function chineseNum(n: number): string {
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
  if (n <= 0 || n >= 100) return String(n)
  if (n < 10) return digits[n]
  const tens = Math.floor(n / 10)
  const ones = n % 10
  return `${tens === 1 ? '' : digits[tens]}十${ones ? digits[ones] : ''}`
}

/**
 * 按文件行序给卷标题重新编号：第 1 行「第一卷」，第 2 行「第二卷」……
 * 只改标题行的「第X卷」这一个词，卷名、区间、标题下面的规划正文一个字不动。
 *
 * 卷号是顺序标签。删掉第一卷后剩「第二卷（11-20）」，此时补进 1-10 若按
 * "最大卷号 + 1"会变「第三卷」——区间在最前，编号在最后，书是倒着排的。
 */
export function renumberVolumeHeadings(text: string): string {
  const volumes = parseVolumeHeadings(text)
  if (!volumes.length) return text
  let out = ''
  let cursor = 0
  volumes.forEach((v, i) => {
    out += text.slice(cursor, v.start)
    const line = text.slice(v.start, v.headEnd)
    out += line.replace(/^(#{2,3}[ \t]*)第[一二三四五六七八九十\d]+卷/, `$1第${chineseNum(i + 1)}卷`)
    cursor = v.headEnd
  })
  out += text.slice(cursor)
  return out
}

/**
 * 找章号轴上最靠前的缺口：从第 1 章起，按已规划区间往后走，第一个接不上的位置。
 *   · 1-10 被删、只剩 11-20 → 1-10（不是 21 起）
 *   · 1-10、21-30 → 11-20
 *   · 全接得上 → 最后一卷终点 + 1（正常往下排，默认 30 章一卷）
 *   · 一卷都没规划 → 1-30
 */
export function firstVolumeGap(volumes: ParsedVolume[]): { from: number; to: number } {
  const planned = volumes
    .filter(v => v.from !== null && v.to !== null)
    .sort((a, b) => (a.from as number) - (b.from as number))
  let cursor = 1
  for (const v of planned) {
    const from = v.from as number
    const to = v.to as number
    if (from > cursor) return { from: cursor, to: from - 1 }
    cursor = Math.max(cursor, to + 1)
  }
  return { from: cursor, to: cursor + 29 }
}
