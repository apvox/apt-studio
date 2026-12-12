/**
 * StatsPane — 左栏的「写作统计」页。
 *
 * 统计是写作时瞄一眼的信息，不占编辑区页签：开成页签会把正文顶掉。
 * 它与目录、资料同排，由活动栏切换。
 *
 * 数字全部有源：
 *   · 总字数 / 今日 / 章节数 → `manuscript-store`（`chapters:list` 聚合，与状态栏同口径）
 *   · 连续写作天数 → `books:stats` 的 `writeDays`（只由章节文件 mtime 生成，
 *     打开过书不算写过）
 *   · 近七天 → 每章 mtime 归到本地日期，把当天的章字数加起来
 *   · 卷分布 → `volumes` + 每章的 `volume` 归属（与 `volumeOf()` 同一判据）
 */
import { useEffect, useMemo, useState } from 'react'
import { useManuscriptStore } from '../../../stores/manuscript-store'
import { useProjectStore } from '../../../stores/project-store'
import { host } from '../../../services/ipc-client'

/** 本地日键，和 `books:stats` 的 writeDays 同一格式（不能用 toISOString：早八点前会算成昨天） */
function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

function fmt(n: number): string {
  return n.toLocaleString('zh-CN')
}

export default function StatsPane() {
  const project = useProjectStore(s => s.currentProject)
  const chapters = useManuscriptStore(s => s.chapters)
  const volumes = useManuscriptStore(s => s.volumes)
  const totalWords = useManuscriptStore(s => s.totalWords)
  const todayWords = useManuscriptStore(s => s.todayWords)
  const wordsIncomplete = useManuscriptStore(s => s.wordsIncomplete)

  /** 读失败的章节：聚合数字（总字数 / 近七天）在有失败章时给「—」，不报偏小的确定值 */
  const errorChapters = useMemo(() => chapters.filter(c => c.readError), [chapters])

  const [writeDays, setWriteDays] = useState<string[]>([])

  useEffect(() => {
    /* 没有项目时下面直接早退渲染提示，这里不动状态——
       在 effect 里同步 setState 会多打一次渲染，也没有意义。 */
    if (!project) return
    let alive = true
    void host.invoke('books:stats', [project.path])      .then((list) => { if (alive) setWriteDays(list[0]?.writeDays ?? []) })
      .catch(() => { if (alive) setWriteDays([]) })
    return () => { alive = false }
    /* 只跟书走：`books:stats` 要把每章读一遍数一遍，挂在"每次保存"上等于
       每 800ms 读一次全书（100 章约 1–2 MB）。连续天数按天变，不按秒变。 */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.path])

  /** 连续写作：从今天往前数；今天还没写不算断（从昨天接着数） */
  const streak = useMemo(() => {
    if (writeDays.length === 0) return 0
    const days = new Set(writeDays)
    const cur = new Date()
    let n = 0
    const today = dayKey(cur)
    for (let i = 0; i < 4000; i++) {
      const key = dayKey(cur)
      if (!days.has(key)) {
        if (n === 0 && key === today) { cur.setDate(cur.getDate() - 1); continue }
        break
      }
      n++
      cur.setDate(cur.getDate() - 1)
    }
    return n
  }, [writeDays])

  /** 近七天：每章按 mtime 归日（章的"最后修改"就是那天写的量，不精确到分钟，够看趋势） */
  const week = useMemo(() => {
    const today = new Date()
    const keys: string[] = []
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
      keys.push(dayKey(d))
    }
    const bucket = new Map<string, number>(keys.map(k => [k, 0]))
    for (const c of chapters) {
      const k = dayKey(new Date(c.mtimeMs))
      if (bucket.has(k)) bucket.set(k, (bucket.get(k) ?? 0) + c.words)
    }
    const values = keys.map(k => bucket.get(k) ?? 0)
    return { keys, values, max: Math.max(1, ...values) }
  }, [chapters])

  /** 卷分布：每卷多少章、多少字 */
  const byVolume = useMemo(() => {
    const rows = volumes.map(v => ({ title: v.title, name: v.name, chapters: 0, words: 0 }))
    let orphanChapters = 0
    let orphanWords = 0
    for (const c of chapters) {
      if (c.volume !== null && rows[c.volume]) {
        rows[c.volume].chapters++
        rows[c.volume].words += c.words
      } else {
        orphanChapters++
        orphanWords += c.words
      }
    }
    return { rows, orphanChapters, orphanWords }
  }, [chapters, volumes])

  if (!project) {
    return <div className="st-pane"><p className="st-hint" style={{ padding: 14 }}>先打开一本书</p></div>
  }

  const maxWords = Math.max(1, ...byVolume.rows.map(r => r.words), byVolume.orphanWords)

  return (
    <div className="st-pane">
      <div className="st-pane-scroll">
        <div className="st-stats">
          <div className="st-stats-cards">
            <div className="st-stat">
              <span className="st-stat-k">总字数</span>
              <span
                className="st-stat-v"
                title={wordsIncomplete ? `${errorChapters.length} 章读取失败，合计不完整` : undefined}
              >
                {wordsIncomplete ? '—' : fmt(totalWords)}
              </span>
            </div>
            <div className="st-stat">
              <span className="st-stat-k">今日</span>
              <span className="st-stat-v">{fmt(todayWords)}</span>
            </div>
            <div className="st-stat">
              <span className="st-stat-k">章节</span>
              <span className="st-stat-v">{chapters.length}</span>
            </div>
            <div className="st-stat">
              <span className="st-stat-k">连续写作</span>
              <span className="st-stat-v">{streak}<em>天</em></span>
            </div>
          </div>

          <div className="st-stats-block">
            <p className="st-stats-title">近七天</p>
            <div className="st-bars">
              {week.values.map((v, i) => (
                <div className="st-bar" key={week.keys[i]} title={`${week.keys[i]} · ${fmt(v)} 字`}>
                  <i style={{ height: `${Math.max(2, Math.round((v / week.max) * 100))}%` }} />
                </div>
              ))}
            </div>
            <p className="st-stats-note">
              合计 {wordsIncomplete ? '—' : fmt(week.values.reduce((a, b) => a + b, 0))} 字 · 按每章最后修改时间归日
            </p>
          </div>

          <div className="st-stats-block">
            <p className="st-stats-title">卷分布</p>
            {byVolume.rows.length === 0 && byVolume.orphanChapters === 0 && (
              <p className="st-stats-note">还没建卷。卷在「目录」底部的「新建卷」里建。</p>
            )}
            {byVolume.rows.map(r => (
              <div className="st-volbar" key={r.title}>
                <span className="st-volbar-name" title={`${r.title}${r.name ? `《${r.name}》` : ''}`}>
                  {r.title}{r.name ? `《${r.name}》` : ''}
                </span>
                <span className="st-volbar-track"><i style={{ width: `${Math.round((r.words / maxWords) * 100)}%` }} /></span>
                <span className="st-volbar-num">{r.chapters} 章</span>
              </div>
            ))}
            {byVolume.orphanChapters > 0 && (
              <div className="st-volbar">
                <span className="st-volbar-name">未分卷</span>
                <span className="st-volbar-track"><i style={{ width: `${Math.round((byVolume.orphanWords / maxWords) * 100)}%` }} /></span>
                <span className="st-volbar-num">{byVolume.orphanChapters} 章</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
