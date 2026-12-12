/**
 * 打卡（checkin-store）
 *
 * 用户口径「给写作统计里新设计一个打卡系统，这样打卡算连续写作，
 * 不再算动笔了」——所以「连续写作」这个数字从此**只认打卡**，
 * 不再拿章节文件 mtime 去猜"哪天动过笔"。
 *
 * 为什么不按字数自动打卡：自动打卡等于把"我今天来过"这件事交给文件系统判断，
 * 拖一下章节、改个错字也算数，那这个数字就没意义了。打卡是他亲手按下的一个动作。
 *
 * 存在哪：localStorage（zustand persist）。
 *   · 打卡是"人的习惯"，不属于某一本书，所以不写进书目录；
 *   · 也不进 config —— config 是主进程管的 JSON，为了一串日期再开一条 IPC 通道不值。
 *   · 代价：清掉站点数据会丢。所以这里**只追加不裁剪**（一年最多 366 个 10 字符的键）。
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * 本地日期的 `YYYY-MM-DD`。
 *
 * 不能用 `toISOString().slice(0,10)`：那是 UTC。中国时区早上 8 点前会被算成昨天，
 *   昨晚 23:50 和今早 7:50 会挤成同一天，跨零点那一刻连击就断了。
 */
export function localDayKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 今天零点（只用来做日期加减，避开 DST / 时分秒的干扰） */
export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

/**
 * 连续打卡天数。
 *
 * 规则：从今天往回数；**今天还没打卡时从昨天开始数**——
 * 否则每天零点一过，连续天数就先掉成 0、等他打完卡再跳回来，
 * 那一下"掉了又回来"比数字本身更让人难受。
 */
export function computeStreak(days: readonly string[], now: Date = new Date()): number {
  if (days.length === 0) return 0
  const set = new Set(days)
  const cursor = startOfDay(now)
  if (!set.has(localDayKey(cursor))) cursor.setDate(cursor.getDate() - 1)
  let n = 0
  while (set.has(localDayKey(cursor))) {
    n++
    cursor.setDate(cursor.getDate() - 1)
  }
  return n
}

/** 某个月的打卡天数（按本地日期算） */
export function countInMonth(days: readonly string[], now: Date = new Date()): number {
  const prefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-`
  return days.filter(d => d.startsWith(prefix)).length
}

/**
 * 这个月的日历格子：周日起头，前面补空格。
 * 只给"画点阵"用，所以不返回星期几，null 就是空位。
 */
export function monthCells(now: Date = new Date()): Array<{ day: number; key: string } | null> {
  const y = now.getFullYear()
  const m = now.getMonth()
  const first = new Date(y, m, 1)
  const total = new Date(y, m + 1, 0).getDate()
  const lead = first.getDay() // 0 = 周日
  const cells: Array<{ day: number; key: string } | null> = []
  for (let i = 0; i < lead; i++) cells.push(null)
  for (let d = 1; d <= total; d++) cells.push({ day: d, key: localDayKey(new Date(y, m, d)) })
  return cells
}

interface CheckInState {
  /** 已打卡的本地日期，升序 */
  days: string[]
  /** 打今天的卡；已经打过返回 false（按钮据此显示"已打卡"） */
  checkInToday: () => boolean
}

export const useCheckInStore = create<CheckInState>()(
  persist(
    (set, get) => ({
      days: [],
      checkInToday: () => {
        const key = localDayKey(new Date())
        const days = get().days
        if (days.includes(key)) return false
        // 排序一次，方便"累计天数 / 某月天数"这类按前缀的判断，也不怕系统时间被调回去
        set({ days: [...days, key].sort() })
        return true
      },
    }),
    { name: 'wuqiao-checkin-v1' },
  ),
)
