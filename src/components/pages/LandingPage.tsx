/**
 * LandingPage — 书架（首页）。
 *
 * 版式按书架的信息层级组织：
 *   左栏杆：书印 + 「我的作品」（可展开成书单，当前书再展开最近几章）+ 系统 / 回收站
 *   主区：问候 + 搜索 + 新建 → 四张概览卡 → 继续创作 → 我的作品（四列书卡）
 * 颜色 / 圆角 / 字号走本项目 token，不引入额外的视觉体系。
 *
 * 版式取舍：
 *   ① **书单要挂在「我的作品」底下**。书铺在左栏最下面、回收站夹在中间，
 *      看起来像"书都在回收站里"；层级应当是：作品（可展开）→ 书；回收站是系统级。
 *   ② **封面要浮起来、不要路径**。hover 是整张卡轻轻抬起 + 封面微放大；
 *      书名就是书名，路径是磁盘的事，不该出现在书架（`title` 里也不放）。
 *   ③ **卡上不要 ✕**。删除是件重事，藏在 ⋯ 菜单里（打开 / 改名 / 打开文件夹 /
 *      移到回收站）。✕ 贴在封面上，误点一次就是一次移库。
 *   ④ **新建只在顶部**。左栏底部放「新建」是把一个高频动作塞进角落，
 *      和"设置"混在一起还分不清哪个是哪个。
 *   ⑤ **继续创作钉在当前书**。删掉那本之后，不许拿书架上下一本顶上来假装"你在写它"——
 *      没有当前书就显示"开始新的一本"。
 *   ⑥ **回收站要能清空**，书架要能多选。只有"一条条删"的回收站，等于没有回收站。
 *
 * 数据全部来自主进程（books:list / books:stats / trash:*），页面不做估算。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  ArrowRight, Check, FolderOpen, PenLine, Plus, RotateCcw, Search,
  Trash2, X, Library, Settings, BarChart3, RefreshCw, Image as ImageIcon,
} from 'lucide-react'
import { host } from '../../services/ipc-client'
import { useCompositionGuard } from '../panels/agent/input-composition'
import { useProjectStore } from '../../stores/project-store'
import { useLayoutStore } from '../../stores/layout-store'
import { useManuscriptStore, type ChapterRow } from '../../stores/manuscript-store'
import { useThemeStore, THEME_IS_DARK } from '../../stores/theme-store'
import type { Theme } from '../../stores/theme-store'
import { confirm, toast } from '../ui/feedback'
import CheckInCard from '../stats/CheckInCard'
import { openChapterTab } from '../../services/chapter-tabs'
import { afterTwoFrames, traceActive, traceMark } from '../../services/startup-trace'

interface LandingPageProps {
  onNewProject?: () => void
  onImportNovel?: () => void
  onProjectOpened?: () => void
  /** 直接进工作台（不打开项目） */
  onEnter?: () => void
}

/** 六个纸主题各自的副题；只在空书库时当一句话用 */
const THEME_LINES: Partial<Record<Theme, string>> = {
  'mojing-paper': '铺纸研墨 · 绘就锦绣文章',
  'ink-paper': '落笔生花 · 墨染山河',
  'mist-mountain': '云深不知处 · 笔下起风云',
  'bamboo-grove': '竹林听风 · 文如流水',
  'crimson-dusk': '落日熔金 · 字字珠玑',
  'night-ink': '以墨为骨 · 书写万千世界',
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/* ── 搜索框的自绘光标 ─────────────────────────────────────────
 * Chromium 的插入光标固定 1px 宽，CSS 只能改颜色。放在 12.5px 的字旁边
 * 就是一根细线，跟框、跟字都不成比例。这里把原生光标透明掉，自己画一根
 * 3px 宽的竖条：高度吃输入框行高，位置由「光标前那段文字的实测宽度 +
 * 输入框横向滚动量」算出。中文输入法合成期间切回原生光标（否则候选框
 * 会跟错位置）。 */
let caretMeasureCtx: CanvasRenderingContext2D | null = null
function textWidthUpTo(text: string, font: string): number {
  if (!caretMeasureCtx) {
    caretMeasureCtx = document.createElement('canvas').getContext('2d')
  }
  if (!caretMeasureCtx) return 0
  caretMeasureCtx.font = font
  return caretMeasureCtx.measureText(text).width
}

type SortMode = 'recent' | 'name' | 'size'

interface LibraryBook {
  name: string
  path: string
  chapters: number
  words: number
  todayWords: number
  /** 真的写过字的日子（本地 Y-M-D），主进程按章节文件 mtime 给 */
  writeDays: string[]
  updatedAt: string
  /** 规划总章数（卷纲区间最大值）；没有就是 null，书架不画进度条 */
  planned?: number | null
  /** 有没有自己设的封面（图从 books:covers 取） */
  cover?: boolean
  /** 有章节读失败：words 是偏小的部分和，书架不能当确定字数显示 */
  wordsIncomplete?: boolean
}

/** 回收站一项（主进程 .wuqiao-trash 里的一条） */
interface TrashItem {
  name: string
  bookName: string
  deletedAt: string
  path: string
  chapters: number
  /** null = 有章节读失败或文件已不在；界面显示「—」，不要回退成 0 字 */
  words: number | null
}

/** 路径比较键：C:/ 与 C:\ 视为同一个，大小写不敏感 */
function pathKey(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase()
}

/** 字数：不到一万给「3,241 字」，过了给「12.4 万字」——和作者平时的说法一致 */
function fmtWords(n: number): string {
  if (n <= 0) return ''
  if (n < 10000) return `${n.toLocaleString('zh-CN')} 字`
  return `${(n / 10000).toFixed(1)} 万字`
}

/** 最近更新：今天 / 昨天 / N 天前，再往前给日期 */
function relDate(when: string | Date | null): string {
  if (!when) return ''
  const d = when instanceof Date ? when : new Date(when.replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfThat = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((startOfToday - startOfThat) / 86400000)
  if (days <= 0) return '今天'
  if (days === 1) return '昨天'
  if (days < 7) return `${days} 天前`
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

/** 最后一次**真的写字**的日子；只打开过、没动过正文的书算「没写过」 */
function lastWriteDate(b: { writeDays: string[] }): Date | null {
  let best: Date | null = null
  for (const key of b.writeDays) {
    const [y, m, d] = key.split('-').map(Number)
    if (!y || !m || !d) continue
    const dt = new Date(y, m - 1, d)
    if (!best || dt.getTime() > best.getTime()) best = dt
  }
  return best
}

/** 版本号比较：按点分段比数字，1.2.10 > 1.2.9（字符串直接比会得出相反的结论）。
 *  缺段按 0 算（1.0 = 1.0.0）；带 -beta 之类的后缀只看数字部分，够用了。 */
function compareVersion(a: string, b: string): number {
  const pa = a.split(/[.\-+]/).map(n => parseInt(n, 10) || 0)
  const pb = b.split(/[.\-+]/).map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d !== 0) return d > 0 ? 1 : -1
  }
  return 0
}

/** 封面深浅：书名哈希 → 6 档，同一本书永远是同一档（不做随机，免得每次进来都变） */
function toneOf(name: string): number {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 997
  return h % 6
}

/** 一句随时段变化的问候；不写名字，不假装知道用户是谁 */
function useClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    // 一分钟一次就够：问候和日期都是按天/时段变的，秒级刷新只会让整页重渲染
    const t = setInterval(() => setNow(new Date()), 60000)
    return () => clearInterval(t)
  }, [])
  const h = now.getHours()
  const greeting = h < 5 ? '夜深了' : h < 11 ? '早上好' : h < 14 ? '中午好' : h < 18 ? '下午好' : '晚上好'
  return {
    now,
    greeting,
    dateLine: `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 · ${WEEKDAYS[now.getDay()]}`,
  }
}

/**
 * 封面：设过图的用图；没设图的是一张**纸**（固定暖纸色 + 墨字竖排书名），
 * 不跟主题底色走 —— 深色主题里也要看得出"这是一本书"，而不是一块空黑板。
 * 左下角那枚朱印是没封面时的落款。
 *
 * 书名浮在封面上（稿子的做法），不在封面下面再写一遍——
 *   一张卡里同一句话出现两次，眼睛要先分辨"哪个才是书名"。
 */
function Cover({ name, large, src }: { name: string; large?: boolean; src?: string }) {
  return (
    <span
      className={`wk-cover wk-cover--t${toneOf(name)}${large ? ' wk-cover--lg' : ''}${src ? ' wk-cover--img' : ''}`}
      aria-hidden="true"
    >
      {src && <img className="wk-cover-img" src={src} alt="" draggable={false} />}
      <span className="wk-cover-title">{name || '无题'}</span>
    </span>
  )
}

/** 「继续创作」那张卡的骨架。**和书架骨架分开**：
 *  原来一个 ShelfSkeleton 同时画 hero 和书墙，而调用处又有两份——
 *  只要重读一次书库（新建对话框关掉、fs 事件、删完书），屏幕上就并排出现两排空书卡。 */
function HeroSkeleton() {
  return (
    <div className="wk-hero wk-anim" style={{ '--d': '60ms' } as CSSProperties} aria-hidden="true">
      <span className="wk-skeleton wk-skeleton--lg-cover" />
      <div className="wk-hero-body">
        <span className="wk-skeleton wk-skeleton--kicker" />
        <span className="wk-skeleton wk-skeleton--hero-title" />
        <span className="wk-skeleton wk-skeleton--hero-meta" />
        <span className="wk-skeleton wk-skeleton--hero-cta" />
      </div>
    </div>
  )
}

/** 书卡骨架：书的形状是固定的，先把最终布局占住，加载完不跳 */
function ShelfSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="wk-shelf wk-anim" style={{ '--d': '120ms' } as CSSProperties} aria-hidden="true">
      <div className="wk-shelf-head"><span className="wk-skeleton wk-skeleton--head" /></div>
      <div className="wk-covers">
        {Array.from({ length: rows }).map((_, i) => (
          <div className="wk-book" key={i}>
            <div className="wk-book-hit">
              <span className="wk-skeleton wk-skeleton--cover" />
              <span className="wk-skeleton wk-skeleton--title" />
              <span className="wk-skeleton wk-skeleton--meta" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export default function LandingPage({ onNewProject, onProjectOpened }: LandingPageProps) {
  const enterProject = useProjectStore(s => s.enterProject)
  const currentProject = useProjectStore(s => s.currentProject)
  const theme = useThemeStore(s => s.theme)
  const openDialog = useLayoutStore(s => s.openDialog)
  const openNewProject = () => openDialog('newProject')
  const openSettings = () => openDialog('settings')
  const currentChapters = useManuscriptStore(s => s.chapters)
  /** 快照属于哪本书：回来时可能已经被 exitProject 清成 null（见下面的 homeChapters） */
  const manuscriptPath = useManuscriptStore(s => s.path)

  const { greeting, dateLine } = useClock()
  const couplet = THEME_LINES[theme as Theme]

  /** 侧栏三页：我的作品 / 写作统计 / 回收站。「我的作品」直接切到作品界面，
   *  不再展开书单，因此没有 worksOpen 状态。 */
  const [nav, setNav] = useState<'works' | 'stats' | 'trash'>('works')
  const [books, setBooks] = useState<LibraryBook[]>([])
  const [trash, setTrash] = useState<TrashItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [sort, setSort] = useState<SortMode>(() => (localStorage.getItem('wuqiao-shelf-sort') as SortMode) || 'recent')
  const [query, setQuery] = useState('')
  /* 搜索框自绘光标：位置（相对输入内容区左缘）与是否该露出来 */
  const searchRef = useRef<HTMLInputElement | null>(null)
  const composingRef = useRef(false)
  const [searchComposing, setSearchComposing] = useState(false)
  const [searchCaret, setSearchCaret] = useState<{ x: number; visible: boolean }>({ x: 0, visible: false })

  const syncSearchCaret = useCallback(() => {
    const el = searchRef.current
    if (!el) return
    const start = el.selectionStart ?? 0
    const end = el.selectionEnd ?? start
    const focused = document.activeElement === el
    if (!focused || composingRef.current || start !== end) {
      setSearchCaret(prev => (prev.visible ? { ...prev, visible: false } : prev))
      return
    }
    const cs = getComputedStyle(el)
    const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
    const x = textWidthUpTo(el.value.slice(0, start), font) - el.scrollLeft
    setSearchCaret(prev => (prev.visible && prev.x === x ? prev : { x, visible: true }))
  }, [])

  /* 值一变就重算：输入时光标在最后一个字后面，浏览器还要等一帧才把
     输入框的横向滚动量更新，所以放到 rAF 里读。 */
  useEffect(() => {
    const id = requestAnimationFrame(syncSearchCaret)
    return () => cancelAnimationFrame(id)
  }, [query, syncSearchCaret])

  const [menu, setMenu] = useState<{ x: number; y: number; book: LibraryBook } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<LibraryBook[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [rename, setRename] = useState<{ book: LibraryBook; value: string } | null>(null)
  /* 中文输入法组词时按回车是上屏选词，不是"改名"（见 input-composition.ts） */
  const guard = useCompositionGuard()
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  /** 封面 dataURL：pathKey → data:image/jpeg;base64,... */
  const [covers, setCovers] = useState<Record<string, string>>({})

  /* ── 侧栏那块会滑的选中底 ────────────────────────────────────────
     位置不能靠 nth-child 推：导航里有分组标题、书数角标会随加载出现/消失，
     推一位就错一位。所以量真实 DOM 的 offsetTop/Left/Width。
     动的是 transform（合成层），不是 top/left —— 切页时主线程在拉书库，
     这一下也不该卡。 */
  const navRef = useRef<HTMLElement | null>(null)
  const [pill, setPill] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const nav = navRef.current
    if (!nav) return
    let alive = true
    const measure = () => {
      if (!alive) return
      const on = nav.querySelector<HTMLElement>('.wk-side-item.is-on')
      if (!on) { setPill(null); return }
      const next = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight }
      // 值没变就别 setState：ResizeObserver 会连着触发好几次，多一次重渲染都是白给的
      setPill(prev => (prev && prev.x === next.x && prev.y === next.y && prev.w === next.w && prev.h === next.h ? prev : next))
    }
    measure()
    /* 三种情况位置会变：窗口改宽（侧栏 268→220）、楷体字标加载完把导航往下推、
       书数变化让「我的作品」多一个角标。ResizeObserver 管第一种，字体管第二种。 */
    const ro = new ResizeObserver(measure)
    ro.observe(nav)
    void document.fonts?.ready.then(measure)
    return () => { alive = false; ro.disconnect() }
  }, [nav, books.length, trash.length])

  /* 书架错开进场只在**第一次**铺开时放：从统计 / 回收站切回作品页时，
     换页本身已经有那一下淡入（.wk-page），再让 12 本书重新排一遍队
     就像"重新加载了一次"。一本书都不许重复入场。 */
  const shelfSeen = useRef(false)
  useEffect(() => {
    if (nav === 'works' && !loading) shelfSeen.current = true
  }, [nav, loading])

  /** 书库 = 磁盘上的书；体量按需统计，统计失败也不挡书架 */
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [list, tr] = await Promise.all([
        host.invoke('books:list'),
        host.invoke('trash:list').catch(() => ({ ok: false, items: [] as TrashItem[] })),
      ])
      const stats = list.length > 0
        ? await host.invoke('books:stats', list.map(b => b.path)).catch(() => [])
        : []
      const byPath = new Map(stats.map(s => [pathKey(s.path), s]))
      setBooks(list.map((b) => {
        const s = byPath.get(pathKey(b.path))
        return {
          name: b.name,
          path: b.path,
          chapters: s?.chapters ?? 0,
          words: s?.words ?? 0,
          todayWords: s?.todayWords ?? 0,
          writeDays: s?.writeDays ?? [],
          updatedAt: s?.updatedAt ?? '',
          planned: s?.planned ?? null,
          wordsIncomplete: s?.wordsIncomplete === true,
          cover: b.cover === true,
        }
      }))
      /* 封面：一次 IPC 拿全部（有 cover 标记的才去要），主进程按 2:3 居中裁到 320×480，
         几十 KB 一张。先把已经不存在的封面从缓存里剔掉：
         在资源管理器里删了 .wuqiao/cover.jpg，这里不剔的话主页还挂着那张旧图——
         渲染时 src 是按 path 取的，不看 cover 标记。 */
      const withCover = list.filter(b => b.cover).map(b => b.path)
      const keep = new Set(withCover.map(pathKey))
      setCovers(prev => {
        const next: Record<string, string> = {}
        for (const [k, v] of Object.entries(prev)) if (keep.has(k)) next[k] = v
        return next
      })
      if (withCover.length > 0) {
        void host.invoke('books:covers', withCover)
          .then((map) => setCovers(prev => {
            const next = { ...prev }
            for (const [k, v] of Object.entries(map)) next[pathKey(k)] = v
            return next
          }))
          .catch(() => { /* 封面挂了不影响书架 */ })
      }
      setTrash(Array.isArray(tr?.items) ? tr.items : [])
      setError('')
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : '读书库失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  // 测量打点：书架挂载完成；页面加载完且两帧之后再记「可交互」
  useEffect(() => {
    if (!traceActive()) return
    traceMark('renderer:landing-mounted')
    const markShell = () => afterTwoFrames(() => traceMark('renderer:interactive-shell'))
    if (document.readyState === 'complete') markShell()
    else window.addEventListener('load', markShell, { once: true })
  }, [])

  /* 新建/导入对话框关掉就重读一次书架。
     为什么不是只靠 fs:project-changed：那个事件是**主进程 watcher** 发的，
     新建的书还没进 watcher（要等 project:open 才挂上），书已经落盘了但没人通知书架，
     表现就是「新建了看不到刚建的书」。对话框一关就重读，不依赖 watcher。 */
  const newProjectOpen = useLayoutStore(s => s.dialogs.newProject)
  const importNovelOpen = useLayoutStore(s => s.dialogs.importNovel)
  const dialogWasOpen = useRef(false)
  useEffect(() => {
    const open = newProjectOpen || importNovelOpen
    if (open) { dialogWasOpen.current = true; return }
    if (!dialogWasOpen.current) return
    dialogWasOpen.current = false
    void load()
  }, [newProjectOpen, importNovelOpen, load])

  /* 别处（编辑区、助手）动了盘 → 书架跟着变；文件监听已经在主进程里做了，
     这里只听那一条事件，不自己再挂 fs.watch。 */
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = host.on('fs:project-changed', () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { void load() }, 400)
    })
    return () => { if (timer) clearTimeout(timer); off() }
  }, [load])

  /* ── 统计：四个数字都来自主进程，没有一个是估的 ── */
  const totals = useMemo(() => {
    let words = 0
    let today = 0
    let incomplete = false
    for (const b of books) {
      words += b.words
      today += b.todayWords
      if (b.wordsIncomplete) incomplete = true
    }
    return { words, today, incomplete }
  }, [books])

  /* 连续写作天数不在这里算了用户：「打卡算连续写作，不再算动笔了」）。
     它现在只有一个来源：`checkin-store` 里的打卡记录，由 `CheckInCard` 自己读。
     主页顶上那排「本作品 / 总字数 / 连续写作 / 今日」也已经砍掉 —— 写作统计页里都有。 */

  /** 当前这本（继续创作钉死它，删了就不找替代品）。
   *  认的是「真正进去过的那本」= localStorage `wuqiao-last-opened`（进场时由 App 写），
   *    不是 currentProject——新建书时 currentProject 立刻就有了，但人还没进去，
   *    那本空书不该已经占着「最近写作」。 */
  const [lastOpened] = useState<string>(() => {
    try { return localStorage.getItem('wuqiao-last-opened') || '' } catch { return '' }
  })
  const continuing = useMemo(() => {
    if (!lastOpened) return null
    return books.find(b => pathKey(b.path) === pathKey(lastOpened)) ?? null
  }, [books, lastOpened])

  /**
   * 主页自己的章节快照 —— 补一个真 bug：
   *
   * manuscript-store 里装的是「当前打开的那本」的章节：`useManuscriptSync` 一看到
   * `currentProject` 变 null 就 `refresh(null)` 把快照清空。而回主页有两条路：
   *   · 标题栏「返回」→ 只 setEntered(false)，项目还开着 → 快照还在 → 最近三章正常；
   *   · 侧栏「返回主页」→ `exitProject()` → 快照被清空 → **最近三章永远是空的**，
   *     连「继续创作」也会把一本写了 30 万字的书写成「还没写正文 · 30.2 万字」。
   *
   * 所以：快照就是这本书时直接用它（它跟着 fs 事件实时更新，别重复读盘）；
   * 不是（或者已经清空）就按 continuing 自己拉一次 `chapters:list`。
   * 两份数据必须先核对 path 再用：store 里可能是**另一本**书的章节，
   *   不核对就会把 B 书的章号写到 A 书的位置上。
   */
  const snapshotIsMine = !!continuing && !!manuscriptPath
    && pathKey(manuscriptPath) === pathKey(continuing.path)
  /** 自己拉的那份，带上它属于哪本书：切书的一瞬间不能把上一本的章节显示出来 */
  const [homeChapters, setHomeChapters] = useState<{ path: string; rows: ChapterRow[] }>({ path: '', rows: [] })
  useEffect(() => {
    /* 快照可用就不另拉（它跟着 fs 事件实时更新，这里再读一次盘纯属多余） */
    if (!continuing || snapshotIsMine) return
    let alive = true
    const key = pathKey(continuing.path)
    void host.invoke('chapters:list', continuing.path).then((res) => {
      if (!alive) return
      setHomeChapters({ path: key, rows: res && res.ok ? res.chapters : [] })
    }).catch(() => {
      if (alive) setHomeChapters({ path: key, rows: [] })
    })
    return () => { alive = false }
    /* continuing 每次重读书库都是新对象：顺手当作"磁盘可能变了"的信号重拉一次 */
  }, [continuing, snapshotIsMine])

  /** 书架排序：最近 / 书名 / 体量。写在 localStorage，下次进来还是这个顺序。
   *  当前这本**也要在书架上**（稿子就是这样：hero 是「接着写」，书架是「全部书」）。
   *    上一版把它从书架上滤掉了，结果「作品 8 本 / 我的作品 7 本」自相矛盾，
   *    而且当前这本书在书架上既不能改名也不能删——最常动的那本反而没入口。 */
  const shelf = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = books.filter(b => !q || b.name.toLowerCase().includes(q))
    if (sort === 'name') return list.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
    if (sort === 'size') return list.sort((a, b) => b.words - a.words || b.chapters - a.chapters)
    return list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  }, [books, sort, query])

  /** 这本书是不是"正开着的那本"（卡片角标 / 侧栏高亮） */
  const isCurrent = useCallback(
    (b: LibraryBook) => !!currentProject && pathKey(b.path) === pathKey(currentProject.path),
    [currentProject],
  )

  /** 当前书的最近三章（有正文的，倒序）——「继续创作」那句「写到第 N 章」用它；
   *  侧栏书单砍掉之后它只剩这一处用处（不再给侧栏铺章节行）。
   *  优先用书稿快照；快照被清空（侧栏「返回主页」那条路）时用上面自己拉的那份。 */
  const recentChapters = useMemo(() => {
    if (!continuing) return []
    const rows = snapshotIsMine
      ? currentChapters
      : (pathKey(homeChapters.path) === pathKey(continuing.path) ? homeChapters.rows : [])
    return [...rows].filter(c => c.words > 0).sort((a, b) => b.n - a.n).slice(0, 3)
  }, [continuing, currentChapters, snapshotIsMine, homeChapters])

  /** 检查更新。
   *  版本号的"当前值"是打包时 vite 注进来的 __APP_VERSION__（和「关于」同一份），
   *  不在前端另写一个字面量 —— 写了就会在下次发版时对不上。
   *  更新源地址放在 config.json 的 updateUrl（清单格式 {version,url,notes}）。
   *  没配就如实说"还没配"：一个永远弹「已是最新」的按钮，比没有这个按钮更坏。 */
  const checkUpdate = useCallback(async () => {
    const cfg = await host.invoke('config:get').catch(() => null)
    const url = (cfg?.updateUrl || '').trim()
    if (!url) {
      toast.info(`当前 v${__APP_VERSION__} · 还没有配置更新源`)
      return
    }
    /* 清单由主进程拉：生产 CSP 不给渲染层留任意 https 出口，
       更新源地址是用户可配的，交给渲染层 fetch 等于开一条任意出网通道。 */
    const res = await host.invoke('app:check-update')
    if (!res?.ok || !res.latest) {
      toast.error(`更新清单读不到：${res?.error || '未知原因'}`)
      return
    }
    if (compareVersion(res.latest, __APP_VERSION__) > 0) {
      toast.warning(`有新版本 v${res.latest}${res.notes ? ` · ${res.notes}` : ''}`, 8000)
    } else {
      toast.info(`已是最新 · v${__APP_VERSION__}`)
    }
  }, [])

  /* 更新源没配就不显示这个入口：1.0.0 没有自动更新器，一个点了只说"还没配置"的
     按钮比没有更糟。等 config.json 里写了 updateUrl，入口自己出现。 */
  const [updateUrl, setUpdateUrl] = useState('')
  useEffect(() => {
    let alive = true
    void host.invoke('config:get')
      .then(cfg => { if (alive) setUpdateUrl((cfg?.updateUrl || '').trim()) })
      .catch(() => { /* 读不到就不显示，不影响别的 */ })
    return () => { alive = false }
  }, [])

  /* 检查更新要有回执：拉清单可能要等一两秒（网络），期间图标转起来，
     不然点完什么都没发生，人会再点一次。加锁是为了别叠两个请求。 */
  const [checking, setChecking] = useState(false)
  const runCheckUpdate = useCallback(async () => {
    if (checking) return
    setChecking(true)
    try { await checkUpdate() } finally { setChecking(false) }
  }, [checking, checkUpdate])

  /** 切侧栏页。离开书架时顺手收掉"批量选择"：
   *  不然在作品页勾了三本、去看统计再回来，勾选还挂在卡上，而批量条已经没了。 */
  const goNav = useCallback((next: 'works' | 'stats' | 'trash') => {
    setNav(next)
    if (next !== 'works') {
      setSelecting(false)
      setSelected(new Set())
    }
  }, [])

  const pickSort = (mode: SortMode) => {
    setSort(mode)
    try { localStorage.setItem('wuqiao-shelf-sort', mode) } catch { /* 隐私模式忽略 */ }
  }

  /* 菜单：点别处 / 滚动 / Esc 关掉 */
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null) }
    window.addEventListener('click', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  /* 搜索快捷键：Ctrl/⌘ + K 聚焦（和稿子一致，也和常见编辑器一致） */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        document.getElementById('wk-search-input')?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const open = (path: string, chapterNo?: number) => {
    setError('')
    void enterProject(path).then(async () => {
      /* 从侧栏的"最近三章"直接进那一章：enterProject 已经 closeAllTabs 过了，
         这时开 tab 不会被 useManuscriptSync 的"续上次那一章"顶掉（它只在 tab 为空时动手）。
         先等章节清单回来再开：旧书章节可能在书根，路径不能硬拼。 */
      if (chapterNo) {
        await useManuscriptStore.getState().refresh(path)
        const ch = useManuscriptStore.getState().chapters.find((c) => c.n === chapterNo)
        openChapterTab(path, chapterNo, ch?.path)
      }
      onProjectOpened?.()
    }).catch((e: unknown) => {
      setError(e instanceof Error ? e.message : '打开失败')
    })
  }

  const reveal = (book: LibraryBook) => {
    setMenu(null)
    setError('')
    void host.invoke('project:reveal', book.path).then((r) => {
      if (!r.success) setError(r.error || '打不开文件夹')
    }).catch((e: unknown) => setError(e instanceof Error ? e.message : '打不开文件夹'))
  }

  /** 删除 = 移到 .wuqiao-trash（主进程有 isInsideDir 校验）；先过确认框 */
  const doDelete = async () => {
    if (!pendingDelete?.length) return
    setBusy(true)
    /* 要删的书里有"正开着的那本"：先把项目收掉再动磁盘。
       否则它的 wuqiao.db 还开着（Windows 上句柄占着目录，移库会 EBUSY）；
       单本删除能成功，只是因为先离开过工作台——删除口径不能靠运气。 */
    const deletingCurrent = !!continuing && pendingDelete.some(b => pathKey(b.path) === pathKey(continuing.path))
    if (deletingCurrent) {
      try { useProjectStore.getState().exitProject() } catch { /* 收不掉也继续，删除会报真因 */ }
    }
    const failed: string[] = []
    try {
      for (const book of pendingDelete) {
        const res = await host.invoke('books:delete', book.path)
        if (!res.success) failed.push(`${book.name}（${res.error || '没移走'}）`)
      }
    } finally {
      setBusy(false)
    }
    if (deletingCurrent) {
      try {
        const left = useProjectStore.getState().currentProject
        if (left && pendingDelete.some(b => pathKey(b.path) === pathKey(left.path))) {
          useProjectStore.getState().exitProject()
        }
      } catch { /* 状态没清干净不影响书架 */ }
    }
    setPendingDelete(null)
    setSelected(new Set())
    setSelecting(false)
    await load()
    if (failed.length) toast.error(`这几本没删掉：${failed.join('、')}`)
    else toast.success(pendingDelete.length > 1 ? `已移到回收站：${pendingDelete.length} 本` : '已移到回收站')
  }

  const doRename = async () => {
    if (!rename) return
    const value = rename.value.trim()
    if (!value || value === rename.book.name) { setRename(null); return }
    setBusy(true)
    try {
      const res = await host.invoke('books:rename', rename.book.path, value)
      if (!res.success) {
        toast.error(res.error || '改名失败')
        return
      }
      setRename(null)
      await load()
      toast.success('书名已改')
    } finally {
      setBusy(false)
    }
  }

  const restore = async (item: TrashItem) => {
    const res = await host.invoke('trash:restore', item.name)
    if (!res.success) { toast.error(res.error || '还原失败'); return }
    await load()
    toast.success(`《${item.bookName}》已放回书架`)
  }

  const purge = async (item: TrashItem) => {
    const ok = await confirm(
      `彻底删除《${item.bookName}》？\n\n这一项会从磁盘上消失，撤不回来。只是不想要了、但可能还想找回来的话，留着它不占什么。`,
      { title: '彻底删除', confirmText: '彻底删除', cancelText: '留着', danger: true },
    )
    if (!ok) return
    const res = await host.invoke('trash:purge', item.name)
    if (!res.success) { toast.error(res.error || '删不掉'); return }
    await load()
    toast.success('已彻底删除')
  }

  const purgeAll = async () => {
    if (trash.length === 0) return
    const ok = await confirm(
      `清空回收站？\n\n${trash.length} 本书会从磁盘上彻底消失，撤不回来。`,
      { title: '清空回收站', confirmText: '清空', cancelText: '不清空', danger: true },
    )
    if (!ok) return
    setBusy(true)
    const failed: string[] = []
    try {
      for (const item of trash) {
        const res = await host.invoke('trash:purge', item.name)
        if (!res.success) failed.push(item.bookName)
      }
    } finally {
      setBusy(false)
    }
    await load()
    if (failed.length) toast.error(`这几本没删掉：${failed.join('、')}`)
    else toast.success('回收站已清空')
  }

  /** 设/换封面：主进程弹选图框 → 存进书目录 → 重新取这一张 */
  const pickCover = async (book: LibraryBook) => {
    const res = await host.invoke('books:set-cover', book.path)
    if (res.canceled) return
    if (!res.success) { toast.error(res.error || '封面没设置上'); return }
    try {
      const map = await host.invoke('books:covers', [book.path])
      setCovers(prev => {
        const next = { ...prev }
        for (const [k, v] of Object.entries(map)) next[pathKey(k)] = v
        return next
      })
      setBooks(prev => prev.map(b => pathKey(b.path) === pathKey(book.path) ? { ...b, cover: true } : b))
      toast.success('封面已换')
    } catch { toast.success('封面已保存') }
  }

  const dropCover = async (book: LibraryBook) => {
    const res = await host.invoke('books:clear-cover', book.path)
    if (!res.success) { toast.error(res.error || '去不掉封面'); return }
    setCovers(prev => {
      const next = { ...prev }
      delete next[pathKey(book.path)]
      return next
    })
    setBooks(prev => prev.map(b => pathKey(b.path) === pathKey(book.path) ? { ...b, cover: false } : b))
    toast.success('已恢复自绘封面')
  }

  const toggleSelected = (book: LibraryBook) => {    setSelected(prev => {
      const next = new Set(prev)
      const k = pathKey(book.path)
      if (next.has(k)) next.delete(k)
      else next.add(k)
      return next
    })
  }

  const selectedBooks = useMemo(
    /* 批量删 = 书架上勾到的每一本，**包括正开着的那本**。
       不能把当前这本排除在批量外：否则"八本书删到只剩一本"时批量永远少删一本，
       而单本 ⋯ 菜单又能删掉它——同一个删除不能有两套口径。
       现在统一：要删就连它一起删，删完把项目状态收掉（见 doDelete）。 */
    () => books.filter(b => selected.has(pathKey(b.path))),
    [books, selected],
  )

  /** 能进批量的书（全选、计数都以它为准） */
  const selectableKeys = useMemo(
    () => shelf.map(b => pathKey(b.path)),
    [shelf],
  )

  /* 空书库仍保留主页骨架（左栏 + 问候 + 书架区），只收起需要数据的
     最近写作与卡片，书架区显示空状态，不整屏只放一个「新建第一本」。 */

  return (
    <div className="wk-root" data-dark={THEME_IS_DARK[theme as Theme] ? '1' : '0'}>
      <div className="wk-shell">
        {/* ── 左栏杆：书印 → 我的作品 / 写作统计 → 系统 / 回收站 ── */}
        <aside className="wk-side no-select">
          <div className="wk-side-brand">
            {/* 字标：楷体「无巧」+ 小一号、拉开字距的「写作」。
                名字只出现一次，靠字形与字号差做标志感。 */}
            <button className="wk-side-brand-btn" onClick={() => goNav('works')} title="回到书架">
              <span className="wk-side-brand-cn">无巧</span>
              <span className="wk-side-brand-sub">写作</span>
            </button>
          </div>

          <nav className="wk-side-nav" aria-label="书架导航" ref={navRef}>
            {/* 选中底：一块底在项与项之间滑动，而不是"这一项突然变了色"。
                它是装饰，读屏和 Tab 都不该碰上它。 */}
            {pill && (
              <span
                className="wk-side-pill"
                aria-hidden
                style={{
                  width: pill.w,
                  height: pill.h,
                  '--wk-pill-x': `${pill.x}px`,
                  '--wk-pill-y': `${pill.y}px`,
                } as CSSProperties}
              />
            )}
            {/* 「我的作品」不展开书单：书都在主区，侧栏再铺一遍就是同一份数据
                两个列表，还多一次「展开还是跳转」的猜测。 */}
            <button
              className={`wk-side-item${nav === 'works' ? ' is-on' : ''}`}
              onClick={() => goNav('works')}
            >
              <Library size={16} className="wk-side-icon" />
              <span className="wk-side-label">我的作品</span>
              <span className="wk-side-count">{books.length}</span>
            </button>

            <button
              className={`wk-side-item${nav === 'stats' ? ' is-on' : ''}`}
              onClick={() => goNav('stats')}
            >
              <BarChart3 size={16} className="wk-side-icon" />
              <span className="wk-side-label">写作统计</span>
            </button>

            <p className="wk-side-sep"><span>系统</span></p>

            {/* 检查更新排在回收站下面：回收站常看，更新偶尔点，常用的在上。
                两者同属「系统」组。 */}
            <button
              className={`wk-side-item${nav === 'trash' ? ' is-on' : ''}`}
              onClick={() => goNav('trash')}
            >
              <Trash2 size={16} className="wk-side-icon" />
              <span className="wk-side-label">回收站</span>
              {trash.length > 0 && <span className="wk-side-count">{trash.length}</span>}
            </button>

            {updateUrl && (
              <button
                className={`wk-side-item${checking ? ' is-busy' : ''}`}
                onClick={() => void runCheckUpdate()}
                disabled={checking}
                title={`当前 v${__APP_VERSION__}`}
                aria-busy={checking}
              >
                <RefreshCw size={16} className="wk-side-icon" />
                <span className="wk-side-label">检查更新</span>
              </button>
            )}

            {/* 「书库文件夹」只在打开书后的工作台出现：主页是挑书的地方，
                在主页放「打开整个书库目录」会让人以为是资源管理器。 */}
          </nav>

          {/* 左下角只有「设置」（开源版不登录）。
              工作台右上角也有设置：同一件事在两屏各一个入口，但不并排出现。
              版本号贴在这一行右端，报问题时能直接看到版本。 */}
          <div className="wk-side-foot">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                className="wk-side-action"
                style={{ flex: 1, width: 'auto' }}
                title="设置（通用 / 外观 / 编辑器 / 模型）"
                onClick={openSettings}
              >
                <Settings size={16} className="wk-side-icon" />
                设置
              </button>
              <span
                title={`无巧 v${__APP_VERSION__}`}
                style={{
                  flex: 'none', paddingRight: 4, fontVariantNumeric: 'tabular-nums',
                  fontSize: 11, color: 'var(--color-text-muted)', cursor: 'default', userSelect: 'text',
                }}
              >
                v{__APP_VERSION__}
              </span>
            </div>
          </div>
        </aside>

        {/* ── 主区 ── */}
        <main className="wk-main">
          <header className="wk-top">
            <div className="wk-top-left">
              <h1 className="wk-greeting">
                {nav === 'trash' ? '回收站' : nav === 'stats' ? '写作统计' : `${greeting}，今天想写点什么？`}
              </h1>
              <p className="wk-top-meta">
                {nav === 'trash'
                  ? '删掉的书都在这儿，可以放回去'
                  : nav === 'stats'
                    ? `${books.length} 本作品 · 全库口径`
                    : dateLine}
              </p>
              {error && <p className="wk-error">{error}</p>}
            </div>
            <div className="wk-actions">
              {nav === 'works' && (
                <>
                  {books.length > 0 && (
                    <label className="wk-search" htmlFor="wk-search-input">
                      <Search size={13} className="wk-search-icon" />
                      <span className={`wk-search-field${searchComposing ? ' is-composing' : ''}`}>
                        <input
                          id="wk-search-input"
                          ref={searchRef}
                          className="wk-search-input"
                          placeholder="搜索作品"
                          value={query}
                          onChange={e => setQuery(e.target.value)}
                          spellCheck={false}
                          onFocus={syncSearchCaret}
                          onBlur={() => setSearchCaret(prev => ({ ...prev, visible: false }))}
                          onClick={() => requestAnimationFrame(syncSearchCaret)}
                          onKeyUp={() => requestAnimationFrame(syncSearchCaret)}
                          onKeyDown={() => requestAnimationFrame(syncSearchCaret)}
                          onSelect={syncSearchCaret}
                          onScroll={syncSearchCaret}
                          onCompositionStart={() => {
                            composingRef.current = true
                            setSearchComposing(true)
                            setSearchCaret(prev => ({ ...prev, visible: false }))
                          }}
                          onCompositionEnd={() => {
                            composingRef.current = false
                            setSearchComposing(false)
                            requestAnimationFrame(syncSearchCaret)
                          }}
                        />
                        {searchCaret.visible && (
                          <span
                            className="wk-search-caret"
                            aria-hidden="true"
                            style={{ left: `${searchCaret.x}px` }}
                          />
                        )}
                      </span>
                      <kbd className="wk-search-kbd">Ctrl K</kbd>
                    </label>
                  )}
                  {/* 空书库时顶部不出「新建作品」：新建入口只在下面书架区的空状态里出一次。
                      两处都摆 = 同一件事两个入口，而且第一眼看到的是两个按钮、不是空书架。 */}
                  {books.length > 0 && (
                    <button className="wk-btn wk-btn--action" onClick={onNewProject ?? openNewProject}>
                      <Plus size={14} /> 新建作品
                    </button>
                  )}
                </>
              )}
              {/* 回收站只在列表底部留一个「清空回收站」；顶部那个是同一件事的第二个按钮 */}
            </div>
          </header>

          {/* key=nav：换页时整块重挂，滚动条回到顶部（从上往下看新内容），
              同时给 .wk-page 一次进场。同一页再点一次不会重挂 —— React 的 key 没变。 */}
          <div className="wk-home wk-page" key={nav}>
            {nav === 'works' ? (
              <>
                {/* 继续创作：钉在当前这本书上 */}
                {books.length > 0 && (loading ? <HeroSkeleton /> : continuing ? (
                  <div className="wk-hero wk-anim">
                    <Cover name={continuing.name} large src={covers[pathKey(continuing.path)]} />
                    <div className="wk-hero-body">
                      <p className="wk-hero-kicker">继续创作</p>
                      <h2 className="wk-hero-title">{continuing.name}</h2>
                      <p className="wk-hero-meta">
                        {[
                          /* 「写到第 N 章」= 有正文的最后一章；不能拿"共 N 章"冒充当前进度 */
                          recentChapters[0] ? `写到第 ${recentChapters[0].n} 章` : '还没写正文',
                          continuing.wordsIncomplete ? '— 字' : fmtWords(continuing.words),
                          lastWriteDate(continuing) ? `最后动笔 ${relDate(lastWriteDate(continuing))}` : '',
                        ].filter(Boolean).join(' · ')}
                      </p>
                      {/* 进度 = 已写章数 / 卷纲规划总章数（都是真实数据）。
                          卷纲没写区间（planned 为 null）就不画——不编目标。 */}
                      {continuing.planned ? (
                        <span className="wk-progress" title={`已写 ${continuing.chapters} 章，卷纲规划 ${continuing.planned} 章`}>
                          <span className="wk-progress-track">
                            <i style={{ width: `${Math.min(100, Math.round((continuing.chapters / continuing.planned) * 100))}%` }} />
                          </span>
                          <em>{continuing.chapters} / {continuing.planned} 章</em>
                        </span>
                      ) : null}
                      {/* 唯一的可聚焦元素：它的 ::after 铺满整卡（landing.css 里的 stretched-link），
                          点封面、点空白处都进这本书，Tab 也只停一次。
                          原来是给整个 div 挂 onClick —— 键盘用户按遍 Tab 都进不去最该进的那本书。 */}
                      <button className="wk-hero-cta" onClick={() => open(continuing.path)}>
                        继续写作 <ArrowRight size={13} />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="wk-hero wk-hero--empty wk-anim">
                    <div className="wk-hero-body">
                      <p className="wk-hero-kicker">还没有打开的作品</p>
                      <h2 className="wk-hero-title">新建一本，从第一章开始</h2>
                      <p className="wk-hero-meta">也可以在下面挑一本继续写</p>
                      <button className="wk-hero-cta wk-hero-cta--btn" onClick={onNewProject ?? openNewProject}>
                        新建作品 <Plus size={13} />
                      </button>
                    </div>
                  </div>
                ))}

                {/* 我的作品 */}
                <section className="wk-shelf">
                  <div className="wk-shelf-head">
                    <h2 className="wk-shelf-title">我的作品<span className="wk-shelf-count">{shelf.length} 本</span></h2>
                    <div className="wk-shelf-tools">
                      {books.length > 0 && creatingSortButton(sort, pickSort)}
                      {books.length > 0 && (!selecting ? (
                        <button className="wk-link" onClick={() => setSelecting(true)}>选择</button>
                      ) : (
                        <button className="wk-link" onClick={() => { setSelecting(false); setSelected(new Set()) }}>取消选择</button>
                      ))}
                    </div>
                  </div>

                  {/* 加载中先给骨架：不然第一帧就是"书架是空的 + 新建书籍"，
                      书其实在读，人会以为自己的书没了。 */}
                  {loading ? (
                    <ShelfSkeleton />
                  ) : shelf.length === 0 ? (
                    <div className="wk-shelf-empty">
                      {query ? (
                        <p className="wk-shelf-empty-main">没有名字里带「{query}」的作品</p>
                      ) : (
                        <>
                          <p className="wk-shelf-empty-main">书架是空的，从第一本开始</p>
                          <span className="wk-shelf-empty-rule" aria-hidden />
                          <p className="wk-shelf-empty-line">{couplet}</p>
                          <button className="wk-btn wk-btn--primary wk-btn--lg" onClick={onNewProject ?? openNewProject}>
                            <Plus size={14} /> 新建书籍
                          </button>
                        </>
                      )}
                      {/* 「回收站里还有 N 本」删了：书架空了的时候，人要看的是"怎么开始"，
                          回收站台账在左栏那儿本来就有入口。 */}
                    </div>
                  ) : (
                    <div className={`wk-covers${selecting ? ' is-selecting' : ''}`}>
                      {shelf.map((b, i) => {
                        const on = selected.has(pathKey(b.path))
                        const cur = isCurrent(b)
                        /* 第一屏的书错开 22ms 落下（最多排到第 12 本，见 landing.css 的 .wk-anim）；
                           视口外的书不排——它们照样画出来，只是不等动画。 */
                        const enter = !shelfSeen.current && i < 12
                        return (
                          <article
                            className={`wk-book${on ? ' is-picked' : ''}${enter ? ' wk-anim' : ''}`}
                            key={b.path}
                            style={enter ? ({ '--d': `${i * 22}ms` } as CSSProperties) : undefined}
                            /* 右键就是这本书的菜单：改名 / 换封面 / 打开目录 / 移入回收站。
                               原来靠卡角那枚「···」——鼠标要先停到卡上、再挪到角上、再点，
                               三步都对了才开。右键在卡上任意位置一次就到。
                               选择模式下右键=勾选/取消，和左键同义，别在这里开菜单。 */
                            onContextMenu={(e) => {
                              e.preventDefault()
                              if (selecting) {
                                toggleSelected(b)
                                return
                              }
                              const W = 176
                              const H = 216
                              setMenu({
                                x: Math.min(Math.max(8, e.clientX), window.innerWidth - W - 8),
                                y: Math.min(Math.max(8, e.clientY), window.innerHeight - H - 8),
                                book: b,
                              })
                            }}
                          >
                            <button
                              className="wk-book-hit"
                              onClick={() => {
                                if (selecting) {
                                  /* 正开着的那本也能勾：删的时候会先收项目（见 doDelete），
                                     不再出现"批量必须留一本"的双口径。 */
                                  toggleSelected(b)
                                  return
                                }
                                open(b.path)
                              }}
                              title={b.name}
                            >
                      <Cover name={b.name} src={covers[pathKey(b.path)]} />
                              <span className="wk-book-row">
                                <span className="wk-book-title">{b.name}</span>
                                {cur && <span className="wk-badge wk-badge--live">正在写</span>}
                                {!cur && b.chapters === 0 && <span className="wk-badge">草稿</span>}
                              </span>
                              {/* 卡片只报两件事：多少字、什么时候动过，一行说完。
                                  原来字数和「最后编辑 xx」各占一行，新书那两行还是
                                  「还没写过正文」「新建的空白书」两个空话上下叠着——
                                  一排书扫下来像表格的行，不像书架。 */}
                              <span className="wk-book-foot">
                                {b.chapters
                                  ? [b.wordsIncomplete ? '— 字' : fmtWords(b.words), relDate(lastWriteDate(b) ?? b.updatedAt)].filter(Boolean).join(' · ')
                                  : '新建的空白书'}
                              </span>
                            </button>
                            {selecting && (
                              <span className={`wk-pick${cur ? ' is-off' : ''}`} aria-hidden={!on}>
                                {on && <Check size={11} strokeWidth={3} />}
                              </span>
                            )}
                          </article>
                        )
                      })}
                    </div>
                  )}
                </section>
              </>
            ) : nav === 'stats' ? (
              /* ── 写作统计：全书库口径（不是"当前打开的那本"） ── */
              <HomeStats books={books} totals={totals} onOpen={open} />
            ) : (
              /* ── 回收站 ── */
              <section className="wk-trash">
                {trash.length === 0 ? (
                  <div className="wk-trash-empty">
                    <Trash2 size={22} strokeWidth={1.2} />
                    <p>回收站是空的</p>
                    <span>删掉的书会先放这儿，不会立刻从磁盘消失</span>
                  </div>
                ) : (
                  <>
                    <div className="wk-trash-head">
                      <span>{trash.length} 本</span>
                      <button className="wk-btn wk-btn--danger" disabled={busy} onClick={() => void purgeAll()}>清空回收站</button>
                    </div>
                    <div className="wk-trash-list">
                      {trash.map(item => (
                        <div className="wk-trash-row" key={item.name}>
                          <Cover name={item.bookName} />
                          <div className="wk-trash-body">
                            <p className="wk-trash-name">{item.bookName}</p>
                            <p className="wk-trash-meta">
                              {[item.chapters ? `${item.chapters} 章` : '没有正文', item.words === null ? '—' : fmtWords(item.words), item.deletedAt ? `删于 ${item.deletedAt}` : '']
                                .filter(Boolean).join(' · ')}
                            </p>
                          </div>
                          <div className="wk-trash-actions">
                            <button className="wk-btn" disabled={busy} onClick={() => void restore(item)}>
                              <RotateCcw size={12} /> 还原
                            </button>
                            <button className="wk-btn wk-btn--ghost-danger" disabled={busy} onClick={() => void purge(item)}>
                              彻底删除
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </section>
            )}
          </div>

          {/* 批量条：选择模式下贴在主区底部，不挡书卡 */}
          {selecting && nav === 'works' && (
            <div className="wk-batchbar">
              <button
                className="wk-link"
                onClick={() => setSelected(prev => (
                  prev.size >= selectableKeys.length && selectableKeys.length > 0
                    ? new Set()
                    : new Set(selectableKeys)
                ))}
              >
                {selectableKeys.length > 0 && selected.size >= selectableKeys.length ? '取消全选' : '全选'}
              </button>
              <span className="wk-batchbar-count">{selected.size > 0 ? `已选 ${selected.size} 本` : '点书卡选择'}</span>
              <button
                className="wk-btn wk-btn--danger"
                disabled={selectedBooks.length === 0 || busy}
                onClick={() => setPendingDelete(selectedBooks)}
              >
                <Trash2 size={13} /> 移到回收站
              </button>
            </div>
          )}
        </main>
      </div>

      {/* 卡上的 ⋯ 菜单 */}
      {menu && (
        <div
          className="wk-menu"
          style={{ left: Math.max(8, menu.x), top: menu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button className="wk-menu-item" onClick={() => { setMenu(null); open(menu.book.path) }}>
            <ArrowRight size={12} /> 打开
          </button>
          <button className="wk-menu-item" onClick={() => { setMenu(null); setRename({ book: menu.book, value: menu.book.name }) }}>
            <PenLine size={12} /> 改书名
          </button>
          <button className="wk-menu-item" onClick={() => { const b = menu.book; setMenu(null); void pickCover(b) }}>
            <ImageIcon size={12} /> {menu.book.cover ? '换封面' : '设封面'}
          </button>
          {menu.book.cover && (
            <button className="wk-menu-item" onClick={() => { const b = menu.book; setMenu(null); void dropCover(b) }}>
              <X size={12} /> 去掉封面
            </button>
          )}
          <button className="wk-menu-item" onClick={() => reveal(menu.book)}>
            <FolderOpen size={12} /> 打开文件夹
          </button>
          <button className="wk-menu-item wk-menu-item--danger" onClick={() => { setMenu(null); setPendingDelete([menu.book]) }}>
            <Trash2 size={12} /> 移到回收站
          </button>
        </div>
      )}

      {/* 改名 */}
      {rename && (
        <div className="wk-mask" onClick={() => !busy && setRename(null)}>
          <div className="wk-dialog" onClick={(e) => e.stopPropagation()}>
            <p className="wk-dialog-title">改书名</p>
            <p className="wk-dialog-note">书名就是书在磁盘上的目录名，改完书签、最近打开会一起跟着变。</p>
            <input
              className="wk-dialog-input"
              value={rename.value}
              autoFocus
              maxLength={60}
              onChange={e => setRename({ ...rename, value: e.target.value })}
              {...guard.compositionHandlers}
              onKeyDown={(e) => {
                if (guard.isGuarded(e)) return
                if (e.key === 'Enter') void doRename()
                if (e.key === 'Escape') setRename(null)
              }}
            />
            <div className="wk-dialog-actions">
              <button className="wk-btn" disabled={busy} onClick={() => setRename(null)}>取消</button>
              <button className="wk-btn wk-btn--primary" disabled={busy || !rename.value.trim()} onClick={() => void doRename()}>改</button>
            </div>
          </div>
        </div>
      )}

      {/* 删书确认 */}
      {pendingDelete && pendingDelete.length > 0 && (
        <div className="wk-mask" onClick={() => !busy && setPendingDelete(null)}>
          <div className="wk-dialog" onClick={(e) => e.stopPropagation()}>
            <p className="wk-dialog-title">{pendingDelete.length > 1 ? `把 ${pendingDelete.length} 本移到回收站？` : '移到回收站？'}</p>
            <p className="wk-dialog-note">
              {pendingDelete.length === 1
                ? `《${pendingDelete[0].name}》会整本移进书库的回收站，不会立刻从磁盘消失，随时能还原。`
                : pendingDelete.map(b => `《${b.name}》`).join('、') + ' 会一起移进回收站，随时能还原。'}
            </p>
            <div className="wk-dialog-actions">
              <button className="wk-btn" disabled={busy} onClick={() => setPendingDelete(null)}>再想想</button>
              <button className="wk-btn wk-btn--danger" disabled={busy} onClick={() => void doDelete()}>
                {busy ? '正在移…' : '移到回收站'}
              </button>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="wk-toast wk-toast--error" role="alert">
          <span>{error}</span>
          <button className="wk-toast-close" onClick={() => setError('')} aria-label="关闭"><X size={12} /></button>
        </div>
      )}
    </div>
  )
}

/** 主页的「写作统计」：**整个书库**的口径，不是"当前打开的那本"
 *  （工作台里的 StatsPane 是逐章/逐日地算当前书，这里拿不到那套数据，也不该混用）。
 *
 *  手上只有 books:stats 给的那几样：每本 words / chapters / todayWords / writeDays[]。
 *
 *  改版：
 *    · 顶上放**打卡卡**（和工作台那一页同一个组件）——连续天数从此只认打卡；
 *    · 「连续写作」从数字行里删掉（卡里已经有了，同一件事不放两处）；
 *    · 「近七天哪天动过笔」整块删掉：打卡卡的月历点阵就是这件事，而且更准
 *      （动笔是文件 mtime 猜的，打卡是他自己按的）。
 */
function HomeStats({ books, totals, onOpen }: {
  books: LibraryBook[]
  totals: { words: number; today: number; incomplete: boolean }
  onOpen: (path: string) => void
}) {
  const ordered = useMemo(() => [...books].sort((a, b) => b.words - a.words), [books])
  const maxWords = Math.max(1, ...ordered.map(b => b.words))
  const chapters = books.reduce((s, b) => s + b.chapters, 0)

  if (books.length === 0) {
    return (
      <div className="wk-sv wk-anim">
        <div className="wk-sv-empty">
          <BarChart3 size={26} strokeWidth={1.1} />
          <p>还没有可以统计的作品</p>
          <span>写满第一章，这里就有数字了</span>
        </div>
      </div>
    )
  }

  const nums = [
    {
      label: '总字数',
      /* 有书读失败：合计是部分和，给「—」而不是一个看似确定的总字数。
         为什么不用「≥N 字」：失败章的字数完全未知，下限推不出来，标 ≥N 是另一种虚报；
         「—」只说"这个数没拿到"。 */
      value: totals.incomplete
        ? '—'
        : totals.words >= 10000 ? (totals.words / 10000).toFixed(1) : String(totals.words),
      unit: totals.incomplete ? '字' : totals.words >= 10000 ? '万' : '字',
    },
    { label: '章节', value: String(chapters), unit: '章' },
    { label: '今日', value: totals.today.toLocaleString('zh-CN'), unit: '字' },
  ]

  return (
    <div className="wk-sv wk-anim">
      <CheckInCard />

      <div className="wk-sv-nums">
        {nums.map(n => (
          <span className="wk-sv-num" key={n.label}>
            <b>{n.value}<em>{n.unit}</em></b>
            <i>{n.label}</i>
          </span>
        ))}
      </div>

      <section className="wk-sv-block">
        <div className="wk-sv-head">
          <h2 className="wk-sv-title">每本</h2>
          <span className="wk-sv-sub">按字数排</span>
        </div>
        <div className="wk-sv-books">
          {ordered.map((b, i) => (
            /* 前 14 本的条子从左边长出来，24ms 一本（见 landing.css 的 .wk-sv-book--in）；
               再往后就是一口气铺满 —— 一页数据不是一页动画。 */
            <button
              className={`wk-sv-book${i < 14 ? ' wk-sv-book--in' : ''}`}
              key={b.path}
              onClick={() => onOpen(b.path)}
              title={`打开《${b.name}》`}
              style={i < 14 ? ({ '--i': i } as CSSProperties) : undefined}
            >
              <span className="wk-sv-book-name">{b.name}</span>
              <span className="wk-sv-book-track">
                <i style={{ width: `${Math.max(2, Math.round((b.words / maxWords) * 100))}%` }} />
              </span>
              <span className="wk-sv-book-num">{b.wordsIncomplete ? '—' : b.words ? fmtWords(b.words) : '还没写'}</span>
              <span className="wk-sv-book-today" title="今天这本书写了多少">{b.todayWords ? `今 +${b.todayWords.toLocaleString('zh-CN')}` : ''}</span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}

/** 排序：三个按钮平铺，不做下拉（书架只有三种排法，摊开比点两层快） */
function creatingSortButton(sort: SortMode, pick: (m: SortMode) => void) {
  const items: Array<{ key: SortMode; label: string }> = [
    { key: 'recent', label: '最近' },
    { key: 'name', label: '书名' },
    { key: 'size', label: '体量' },
  ]
  return (
    <div className="wk-sort" role="group" aria-label="排序">
      {items.map(i => (
        <button
          key={i.key}
          className={`wk-sort-btn${sort === i.key ? ' is-on' : ''}`}
          aria-pressed={sort === i.key}
          onClick={() => pick(i.key)}
        >
          {i.label}
        </button>
      ))}
    </div>
  )
}
