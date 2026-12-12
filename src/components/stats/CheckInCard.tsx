/**
 * CheckInCard — 打卡卡（写作统计页顶部，主页和工作台共用同一份）
 *
 * 用户口径「给写作统计里新设计一个打卡系统，这样打卡算连续写作，
 * 不再算动笔了」「写作统计里也设计高级一点」，随后又指出
 * 「UI 感觉很小，有一大半算空」「日期不算明显」。
 *
 * 设计上刻意**不做仪表盘**：
 *   · 不放四宫格、不放环形进度、不套渐变——那套东西一眼就是"后台系统"；
 *   · 四段纵向：小标 + 打卡按钮 / 衬线大字天数 / 带日期的月历 / 一行汇总。
 *     纵向是因为侧栏只有 268px：横排时左簇和月历各占一头，中间那条空档
 *     正好是"有一大半算空"的来源。
 *   · 月历里写**日期数字**而不是圆点：圆点只能说"这个月打了 18 天"，
 *     说不出"哪几天"，而哪几天才是打卡这件事本身。
 *
 * 为什么两边共用：写作统计在这个 app 里有两处（主页侧栏一页、工作台左栏一页），
 * 上一次"今日/连续/累计"就是两边各写了一份，口径一改就得改两处。
 * 打卡这件事只有一个实现，两处都是引用它。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import {
  useCheckInStore, computeStreak, countInMonth, monthCells, localDayKey,
} from '../../stores/checkin-store'

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

export default function CheckInCard() {
  const days = useCheckInStore(s => s.days)
  const checkInToday = useCheckInStore(s => s.checkInToday)
  /* 只用来重放一次"今天这一格亮起来"的动效；不参与任何状态判断 */
  const [justChecked, setJustChecked] = useState(false)
  const resetTimer = useRef<number | null>(null)
  useEffect(() => () => {
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current)
  }, [])

  const today = useMemo(() => new Date(), [])
  const todayKey = localDayKey(today)
  const todayDate = today.getDate()
  const checkedToday = days.includes(todayKey)
  const streak = useMemo(() => computeStreak(days, today), [days, today])
  const inMonth = useMemo(() => countInMonth(days, today), [days, today])
  const cells = useMemo(() => monthCells(today), [today])
  const daySet = useMemo(() => new Set(days), [days])

  const handleCheckIn = () => {
    if (!checkInToday()) return
    setJustChecked(true)
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current)
    resetTimer.current = window.setTimeout(() => {
      resetTimer.current = null
      setJustChecked(false)
    }, 700)
  }

  return (
    <section className={`wq-ck${justChecked ? ' is-just' : ''}`}>
      <div className="wq-ck-top">
        <p className="wq-ck-label">连续写作</p>
        <button
          type="button"
          className={`wq-ck-btn${checkedToday ? ' is-done' : ''}`}
          onClick={handleCheckIn}
          disabled={checkedToday}
          aria-label={checkedToday ? '今天已打卡' : '今天打卡'}
        >
          {checkedToday ? <><Check size={12} strokeWidth={2.2} />今日已打卡</> : '今日打卡'}
        </button>
      </div>

      {/* key={streak}：数字一变就重挂一次，让 pop 是真的"这一次"重放，
          而不是靠 class 开关去 reset 一个已经跑完的动画。 */}
      <p className="wq-ck-num">
        <b key={streak}>{streak}</b><i>天</i>
      </p>

      <div className="wq-ck-cal">
        <div className="wq-ck-week" aria-hidden>
          {WEEKDAYS.map(w => <span key={w}>{w}</span>)}
        </div>
        <div className="wq-ck-grid">
          {cells.map((c, i) => {
            if (!c) return <span className="wq-ck-cell is-blank" key={`b${i}`} />
            const on = daySet.has(c.key)
            const isToday = c.key === todayKey
            const future = c.day > todayDate
            return (
              <span
                key={c.key}
                className={`wq-ck-cell${on ? ' is-on' : ''}${isToday ? ' is-today' : ''}${future ? ' is-future' : ''}`}
                aria-label={`${today.getMonth() + 1} 月 ${c.day} 日${on ? ' 已打卡' : ''}`}
              >
                {c.day}
              </span>
            )
          })}
        </div>
      </div>

      <p className="wq-ck-foot">
        {today.getMonth() + 1} 月 · 打卡 {inMonth} 天 · 累计 {days.length} 天
      </p>
    </section>
  )
}
