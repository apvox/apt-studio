/**
 * 章节文件命名与「同一章多个变体」的挑选规则 —— 唯一真源。
 *
 * 为什么需要它：
 *   主进程的章节树、书架的章节计数、导出、以及 AI 的 novel-core，各自都要回答
 *   「这一章的文件是哪个」。以前三处各写一套正则：
 *     · native 工具：`/^(?:新书)?第\d+章.*\.md$/`，同一章多份时优先 `第N章.md`
 *     · chapters:list：`/^第\d+章\.md$/`，只认正式版 → 旧书（`新书第N章.md`、
 *       `第3章_另一版.md`）整本看不见，用户以为稿子丢了
 *     · 书架统计：`/^第.+章.*\.md$/`，把同一章的多个变体**重复计数**
 *       （一章显示成两章），还会把 `第一章.md` 这种中文数字算进来，而工具不认
 *   三套口径必然分叉：书架说 60 章，打开书只有 58 章，导出又是 62 章。
 *
 * 补：**中文数字章号**（`第十二章.md`）也是真实存在的旧书命名。
 *   novel-core 早就认它（`cnNumeralToArabic`），主进程这条线不认 ——
 *   于是那几章在左侧目录里隐形，AI 却在读。两头的实现现在**行为对齐**，
 *   并有 `chapter-files.parity.test.ts` 逐条对拍，防再次分叉。
 *
 * 这里只做纯字符串判断（不碰 fs），主进程与渲染进程共用同一份。
 */

/** 章号 token：阿拉伯数字或中文数字（与 novel-core 的 CHAPTER_NUM_TOKEN 同一形状） */
const CHAPTER_NUM_TOKEN = '(\\d+|[零一二两三四五六七八九十百千]+)'

/** 认全部变体：正式版、新书版、任意后缀版，数字与中文数字两种章号 */
export const CHAPTER_FILE_RE = new RegExp(`^(?:新书)?第${CHAPTER_NUM_TOKEN}章.*\\.md$`)

/** 只有「正式版」的形状（`第十二章.md` / `第3章.md`），用于同一章多份时排序 */
const CHAPTER_PLAIN_RE = new RegExp(`^第${CHAPTER_NUM_TOKEN}章\\.md$`)
const CHAPTER_LEGACY_PLAIN_RE = new RegExp(`^新书第${CHAPTER_NUM_TOKEN}章\\.md$`)

/**
 * 中文数字 → 阿拉伯数字（一~九千九百九十九）。
 * 只服务章号：不处理「二百五」这类口语省写，也不接受「〇」——与 novel-core 完全一致。
 */
export function cnNumeralToNumber(text: string): number {
  const s = String(text || '').trim()
  if (!s) return NaN
  if (/^\d+$/.test(s)) return parseInt(s, 10)
  if (!/^[零一二两三四五六七八九十百千]+$/.test(s)) return NaN
  const digits: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }
  let section = 0
  let number = 0
  for (const ch of s) {
    if (ch in digits) {
      number = digits[ch]
    } else {
      const unit = units[ch]
      if (number === 0) number = 1
      section += number * unit
      number = 0
    }
  }
  const n = section + number
  return n > 0 ? n : NaN
}

/** 文件名 → 章号；不是章节文件返回 null */
export function chapterNumberOf(fileName: string): number | null {
  const m = CHAPTER_FILE_RE.exec(fileName)
  if (!m) return null
  const n = cnNumeralToNumber(m[1])
  return Number.isInteger(n) && n > 0 ? n : null
}

/** 是不是「这一章的正式版文件名」（`第N章.md`，不含任何后缀） */
function isPlainName(fileName: string, n: number): boolean {
  const m = CHAPTER_PLAIN_RE.exec(fileName)
  return Boolean(m) && cnNumeralToNumber(m![1]) === n
}

/** 是不是旧命名的正式版（`新书第N章.md`） */
function isLegacyPlainName(fileName: string, n: number): boolean {
  const m = CHAPTER_LEGACY_PLAIN_RE.exec(fileName)
  return Boolean(m) && cnNumeralToNumber(m![1]) === n
}

export interface ChapterFilePick {
  n: number
  /** 选中的文件名（同一章只出一个） */
  file: string
}

/**
 * 同一章多份文件时挑一份，口径照抄 novel-core 的 readChapterText：
 *   ① `第N章.md`（正式版）
 *   ② `新书第N章.md`（旧命名正式版）
 *   ③ 其它变体里最短的（`_改造示范.md` 比 `_改造示范_v2.md` 更像"当前改法"）
 * 只在**没有正式版**时才用变体，避免把示范稿当成正文。
 */
export function pickChapterFiles(fileNames: string[]): ChapterFilePick[] {
  const groups = new Map<number, string[]>()
  for (const name of fileNames) {
    const n = chapterNumberOf(name)
    if (n === null) continue
    const list = groups.get(n)
    if (list) list.push(name)
    else groups.set(n, [name])
  }

  const out: ChapterFilePick[] = []
  for (const [n, names] of groups) {
    const rank = (name: string): number => {
      if (isPlainName(name, n)) return 0
      if (isLegacyPlainName(name, n)) return 1
      return 2
    }
    names.sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b, 'zh'))
    out.push({ n, file: names[0] })
  }
  return out.sort((a, b) => a.n - b.n)
}

/** 同一章的全部文件名（删除一章时要把变体一起收掉，否则删完又"冒出来"） */
export function chapterVariants(fileNames: string[], n: number): string[] {
  return fileNames.filter((name) => chapterNumberOf(name) === n)
}
