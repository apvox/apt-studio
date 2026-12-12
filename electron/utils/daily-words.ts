/**
 * 「今日写了多少字」的真实口径。
 *
 * 旧实现是「今天动过的章节文件，字数全部算进今天」：
 *   一章 3000 字，今天只改了一个标点，状态栏就显示「今日 +3000 字」。
 *   这本书写了三个月、今天开一次，首页可能直接报「今日 +12 万」。
 *   这不是估算误差，是把累计字数当成了当日增量。
 *
 * 正确做法需要一个「今天的起点」。书目录里记一份 `daily-words.json`：
 *   { date, start, total } —— start 是今天第一次统计时的全书字数。
 * 今日增量 = max(0, 当前全书字数 - start)。
 *
 * 首次使用 / 隔了多天再打开：拿不到可信起点，就**以当前字数作为起点**（今天从 0 起算），
 * 而不是把这几天的增长全塞给今天。宁可少报，不虚报。
 */
import fs from 'node:fs'
import path from 'node:path'
import { writeJsonFile } from './config-utils'

interface DailyWordsState {
  date: string
  start: number
  total: number
}

function dateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function readState(file: string): DailyWordsState | null {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DailyWordsState>
    if (!raw || typeof raw.date !== 'string') return null
    const start = Number(raw.start)
    const total = Number(raw.total)
    if (!Number.isFinite(start) || !Number.isFinite(total)) return null
    return { date: raw.date, start, total }
  } catch {
    return null
  }
}

/**
 * 计算并记录今日字数。
 * @param bookDir 书根目录（不是 章节内容）
 * @param totalWords 当前全书字数（去空白口径，与 chapters:list / books:stats 一致）
 */
export function computeTodayWords(bookDir: string, totalWords: number, now = new Date()): number {
  const file = path.join(bookDir, '.wuqiao', 'daily-words.json')
  const today = dateKey(now)
  const yesterday = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const prev = readState(file)

  let start: number
  if (prev && prev.date === today) {
    // 今天已经记过起点：一直用它，否则每次刷新都会把增量抹成 0
    start = prev.start
  } else if (prev && prev.date === yesterday) {
    // 跨天：昨天最后一次统计的总字数，就是今天的起点
    start = prev.total
  } else {
    // 首次使用 / 隔了多天：起点不可信，从当前字数起算
    start = totalWords
  }

  const todayWords = Math.max(0, Math.round(totalWords - start))
  try {
    writeJsonFile(file, { date: today, start, total: totalWords } satisfies DailyWordsState)
  } catch {
    /* 统计失败不影响章节清单本身 */
  }
  return todayWords
}
