/**
 * ManuscriptPane — 侧边栏「目录」页签：卷 → 章节。
 *
 * 这一屏解决的问题（对照旧版 ProjectNav 的章节区）：
 *   · 旧版是一个平铺的「第1章、第2章…」，几百章之后完全靠滚。书是分卷写的，
 *     树却只有一层——这才是"章节内容"和"卷"在界面上脱节的根因。
 *   · 旧版每章只显示编号，字数是侧栏顶部一个总数；写到第 80 章想找"哪几章没写完"
 *     只能一个个点开。
 *   · 旧版没有「新建章节」入口——作家得跟助手说一句才有一章。
 *
 * 数据全部来自 `manuscript-store`（一次读盘，侧栏/状态栏/主页共用）。
 * 卷的判据在主进程，和助手工具的 volumeOf() 同一套；这里只负责显示。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Plus, MoreHorizontal, Trash2, Layers, PenLine, Pencil, Check, ArchiveRestore } from 'lucide-react'
import { useProjectStore } from '../../../stores/project-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { useManuscriptStore, type ChapterRow, type VolumeRow } from '../../../stores/manuscript-store'
import { useAssistantName } from '../../../stores/assistant-store'
import { host } from '../../../services/ipc-client'
import { confirm, toast } from '../../ui/feedback'
import { ContextMenu } from '../../ui/ContextMenu'
import { formatCount } from '../../ui/format-count'
import NewVolumeDialog from './NewVolumeDialog'
import EditVolumeDialog from './EditVolumeDialog'
import ChapterTrashDialog from '../../dialogs/ChapterTrashDialog'
import { chapterTabId, openChapterTab } from '../../../services/chapter-tabs'

/** 卷标题右侧那行灰字：有章就写数，没章就写计划区间 */
function volumeMeta(v: VolumeRow): string {
  if (v.chapters > 0) {
    /* 卷内有章节读失败：合计是偏小的部分和，给「—」而不是一个看似确定的字数。
       哪几章失败在各章行的「统计失败」悬浮提示里点出来，这里不重复列。 */
    const words = v.wordsIncomplete ? '—' : formatCount(v.words)
    return `${v.chapters} 章 · ${words} 字`
  }
  if (v.from !== null && v.to !== null) return `第 ${v.from}-${v.to} 章 · 待写`
  return '未写区间'
}

function dotClass(c: ChapterRow): string {
  if (!c.words) return 'st-dot st-dot--empty'
  if (c.lint && !c.lint.pass) return 'st-dot st-dot--warn'
  if (c.lint) return 'st-dot st-dot--ok'
  return 'st-dot st-dot--draft'
}

/** 状态点的悬浮说明：只说**行上看不见**的那件事（体检结果）。
    章号、章名、字数/待写都在行里写着，再拿 title 复述一遍就是"待写 + 还没写"叠两次。 */
function dotTitle(c: ChapterRow): string | undefined {
  if (!c.words) return undefined
  if (c.lint && !c.lint.pass) return `体检有 ${c.lint.warnings} 条提示（${c.lint.date}）`
  if (c.lint) return `体检通过（${c.lint.date}）`
  return '写了，还没体检'
}

/** 回收站条目数：读一次目录。读不到当 0——入口不出现，但绝不打扰写作 */
async function fetchTrashCount(bookPath: string): Promise<number> {
  try {
    const res = await host.invoke('chapter:trash-list', bookPath)
    return res.items.length
  } catch {
    return 0
  }
}

export default function ManuscriptPane() {
  const assistantName = useAssistantName()
  const currentProject = useProjectStore(s => s.currentProject)
  const chapters = useManuscriptStore(s => s.chapters)
  const volumes = useManuscriptStore(s => s.volumes)
  const loading = useManuscriptStore(s => s.loading)
  const error = useManuscriptStore(s => s.error)
  const activeFile = useEditorStore(s => s.tabs.find(t => t.id === s.activeTabId)?.filePath || '')

  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set())
  /** 批量选章：入口在底部（章节多了逐条点删除不现实） */
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState<Set<number>>(() => new Set())
  /** 卷头右侧 ⋯：改这一卷 / 删这一卷 */
  const [volMenu, setVolMenu] = useState<{ x: number; y: number; vol: VolumeRow } | null>(null)
  const [editVol, setEditVol] = useState<VolumeRow | null>(null)
  const [volumeDialog, setVolumeDialog] = useState(false)
  /** 章节回收站：删掉的章全在里头，恢复 / 永久删 / 定清理策略都在这儿 */
  const [trashOpen, setTrashOpen] = useState(false)
  const [trashCount, setTrashCount] = useState(0)
  /** 正在改名的章（行内输入框）：章号定死，只改名字 */
  const [renaming, setRenaming] = useState<{ n: number; draft: string } | null>(null)
  /** Esc 取消时，输入框卸载会先触发一次 blur——这里挡住那次"取消变成保存" */
  const renameCancelled = useRef(false)

  const refresh = useManuscriptStore(s => s.refresh)

  /* 回收站入口只在里头有东西时出现：空回收站挂一个灰按钮是纯噪音。 */
  const refreshTrashCount = useCallback(async () => {
    if (!currentProject) {
      setTrashCount(0)
      return
    }
    setTrashCount(await fetchTrashCount(currentProject.path))
  }, [currentProject])

  useEffect(() => {
    if (!currentProject) return
    let alive = true
    void fetchTrashCount(currentProject.path).then(n => {
      if (alive) setTrashCount(n)
    })
    return () => {
      alive = false
    }
    /* chapters.length：AI 删章不会走下面的按钮回调，章数变了才重新数一次。
       不用整份 chapters 当依赖——每次保存刷新都会多读一次回收站目录。 */
  }, [currentProject, chapters.length])

  /* 刷新不在这里做：`useManuscriptSync` 挂在 App 上（切书立即拉、fs:project-changed
     防抖 350ms），这样人在「资料 / 知识库」页签时状态栏也不会停在上一本书的数字上。
     面板只读快照；下面这些按钮改完盘之后自己再 refresh 一次。 */

  /* 新建卷的默认区间 = 章号轴上最靠前的缺口，和主进程 `firstVolumeGap` 同一套判据。
     · 1-10 被删、只剩 11-20 → 默认 1-10，而不是 21 起
     · 1-10、21-30 → 默认 11-20
     · 全接得上 → 最后一卷终点 + 1 起
     · 一卷都没规划 → 从第 1 章起 */
  const volumeGap = useMemo(() => {
    const planned = volumes
      .filter(v => v.from !== null && v.to !== null)
      .slice()
      .sort((a, b) => (a.from as number) - (b.from as number))
    let cursor = 1
    for (const v of planned) {
      const from = v.from as number
      const to = v.to as number
      if (from > cursor) return { from: cursor, to: from - 1 }
      cursor = Math.max(cursor, to + 1)
    }
    return { from: cursor, to: cursor + 29 }
  }, [volumes])

  /** 现在还没落进任何卷的最靠前那一章：新建卷的起点若越过它，它会继续留在
   *  「未分卷」——对话框里要当场说清楚，而不是建完让作者自己发现。 */
  const firstOrphan = useMemo(() => {
    let min = 0
    for (const c of chapters) {
      if (c.volume !== null) continue
      if (!min || c.n < min) min = c.n
    }
    return min
  }, [chapters])

  const byVolume = useMemo(() => {
    const buckets: ChapterRow[][] = volumes.map(() => [])
    const orphans: ChapterRow[] = []
    for (const c of chapters) {
      if (c.volume !== null && buckets[c.volume]) buckets[c.volume].push(c)
      else orphans.push(c)
    }
    return { buckets, orphans }
  }, [chapters, volumes])



  const newChapter = useCallback(async () => {
    if (!currentProject) return
    const n = await useManuscriptStore.getState().createChapter(currentProject.path, 1)
    if (n === null) {
      toast.error(useManuscriptStore.getState().error || '新建章节失败')
      return
    }
    /* 用 chapters:list 回的真实路径：旧书章节可能在书根，不能按 章节内容/ 硬拼 */
    const created = useManuscriptStore.getState().chapters.find((c) => c.n === n)
    openChapterTab(currentProject.path, n, created?.path)
    toast.success(`已新建第 ${n} 章`)
  }, [currentProject])

  const deleteChapter = useCallback(async (c: ChapterRow) => {
    if (!currentProject) return
    const ok = await confirm(
      `确定删除「第 ${c.n} 章${c.title ? ` ${c.title}` : ''}」吗？\n\n会移进本书的回收站 .wuqiao-trash/chapters/（${c.readError ? '字数统计失败' : `${formatCount(c.words)} 字`}），删错了还能捞回来。`,
      { title: '删除章节', confirmText: '删除', cancelText: '不删', danger: true },
    )
    if (!ok) return
    /* 走 chapter:delete：文件、章名、体检结果一起收走。
       以前用通用 file:delete 只删文件，章号被下次新建复用时，
       新章会继承旧章的名字（作者报的「删了第一章，标题还叫 11」）。 */
    const done = await useManuscriptStore.getState().deleteChapter(currentProject.path, c.n)
    if (!done) {
      toast.error(useManuscriptStore.getState().error || '没删掉')
      return
    }
    useEditorStore.getState().closeTabById(chapterTabId(c.n))
    await refresh(currentProject.path)
    void refreshTrashCount()
    /* 正文删了但账没销干净（账本模块缺失 / 写盘失败）：说出来，别让作者以为删干净了 */
    const warn = useManuscriptStore.getState().warning
    if (warn) toast.warning(warn)
  }, [currentProject, refresh, refreshTrashCount])

  const deleteVolume = useCallback(async (v: VolumeRow) => {
    if (!currentProject) return
    const plan = v.from !== null && v.to !== null ? `第 ${v.from}-${v.to} 章` : '没写章号区间'
    const ok = await confirm(
      `删除「${v.title}」这一卷？\n\n会从 小说资料/卷纲.md 里去掉这一卷的标题，以及标题下面属于这一卷的规划文字（${plan}）。\n\n章节文件不会被删：这一卷里的 ${v.chapters} 章会移到目录树的「未分卷」下面，想归回去再建一卷、把区间写成它们。`,
      { title: '删除这一卷', confirmText: '删除这一卷', cancelText: '不删', danger: true },
    )
    if (!ok) return
    /* 这里必须 try/catch：通道被 preload 白名单挡住时 invoke 是 **reject**，
       原来没有 catch → 静默失败，界面上就是"点了没反应"用户报的
       「卷还是删不了」就是主进程有 handler、preload 是旧的，invoke 直接被挡）。
       现在失败会真的说出声。 */
    try {
      const res = await host.invoke('volume:delete', currentProject.path, v.index)
      if (!res.success) {
        toast.error(res.error || '没删掉')
        return
      }
      await refresh(currentProject.path)
      toast.success(`已删除「${v.title}」，章节还在「未分卷」里`)
    } catch (e: unknown) {
      toast.error(`删卷失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }, [currentProject, refresh])

  const togglePicked = (n: number) => setPicked(prev => {
    const next = new Set(prev)
    if (next.has(n)) next.delete(n)
    else next.add(n)
    return next
  })

  /** 批量删章：逐章走 chapter:delete（元数据一起收），最后统一刷新一次 */
  const deletePicked = useCallback(async () => {
    if (!currentProject || picked.size === 0) return
    const nums = [...picked].sort((a, b) => a - b)
    const pickedChapters = chapters.filter(c => picked.has(c.n))
    const words = pickedChapters.reduce((n, c) => n + c.words, 0)
    /* 选中章里有读失败的：合计是偏小的部分和，确认框不报这个偏小的数 */
    const wordsDesc = pickedChapters.some(c => c.readError) ? '字数统计失败' : `${formatCount(words)} 字`
    const ok = await confirm(
      `删除选中的 ${nums.length} 章？\n\n第 ${nums.join('、')} 章，共 ${wordsDesc}，会移进本书回收站 .wuqiao-trash/chapters/，删错了还能捞回来。`,
      { title: '批量删除章节', confirmText: `删除 ${nums.length} 章`, cancelText: '不删', danger: true },
    )
    if (!ok) return
    const failed = await useManuscriptStore.getState().deleteChapters(currentProject.path, nums)
    for (const n of nums) {
      if (!failed.includes(n)) useEditorStore.getState().closeTabById(chapterTabId(n))
    }
    setPicked(new Set())
    setPicking(false)
    await refresh(currentProject.path)
    void refreshTrashCount()
    if (failed.length) toast.error(`有 ${failed.length} 章没删掉：第 ${failed.join('、')} 章`)
    else toast.success(`已删除 ${nums.length} 章`)
  }, [currentProject, picked, chapters, refresh, refreshTrashCount])

  if (!currentProject) {
    return (
      <div className="st-pane">
        <div className="st-empty">
          <p className="st-empty-title">还没有打开小说</p>
          <button
            className="st-btn st-btn--primary"
            onClick={() => useLayoutStore.getState().openDialog('newProject')}
          >
            新建一本
          </button>
        </div>
      </div>
    )
  }

  const renderChapter = (c: ChapterRow) => {
    const active = activeFile.replace(/\\/g, '/').toLowerCase() === c.path.toLowerCase()
    const editing = renaming?.n === c.n
    const saveTitle = async (value: string) => {
      setRenaming(null)
      if (renameCancelled.current) { renameCancelled.current = false; return }
      if (!currentProject) return
      if (value.trim() === (c.title || '')) return
      const ok = await useManuscriptStore.getState().renameChapter(currentProject.path, c.n, value)
      if (!ok) toast.error(useManuscriptStore.getState().error || '改章名失败')
    }
    const isPicked = picked.has(c.n)
    return (
      <div
        key={c.n}
        role="button"
        tabIndex={0}
        className={`st-ch${active ? ' is-active' : ''}${picking ? ' is-picking' : ''}${isPicked ? ' is-picked' : ''}`}
        /* 不再挂整行的 title：行里已经有「第 N 章 + 章名 + 字数/待写」，
           再弹一条「第 N 章 xx · 还没写 · 还没写」是把同一句说三遍，
           长章名还会把它撑出屏幕。看不见的体检结果挂在状态点上。 */
        onClick={() => {
          if (picking) { togglePicked(c.n); return }
          if (!editing) openChapterTab(currentProject.path, c.n, c.path)
        }}
        onKeyDown={(e) => {
          if (editing) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            if (picking) togglePicked(c.n)
            else openChapterTab(currentProject.path, c.n, c.path)
          }
        }}
      >
        {picking ? (
          <span className={`st-ch-pick${isPicked ? ' is-on' : ''}`} aria-hidden="true">
            {isPicked && <Check size={9} strokeWidth={3} />}
          </span>
        ) : (
          <span className={dotClass(c)} title={dotTitle(c)} aria-hidden="true" />
        )}
        {editing && renaming && !picking ? (
          <input
            className="st-ch-rename"
            autoFocus
            value={renaming.draft}
            placeholder={`第 ${c.n} 章的章名`}
            onChange={(e) => setRenaming({ n: c.n, draft: e.target.value })}
            onBlur={() => void saveTitle(renaming.draft)}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') { e.preventDefault(); void saveTitle(renaming.draft) }
              if (e.key === 'Escape') { e.preventDefault(); renameCancelled.current = true; setRenaming(null) }
            }}
          />
        ) : (
          <span className="st-ch-name">
            第 {c.n} 章
            {c.title && <em className="st-ch-title">{c.title}</em>}
          </span>
        )}
        {c.readError ? (
          /* 读失败不是「待写」：空章是内容为零，读失败是数字没拿到。两者混在一起，
             作家会以为稿子丢了。悬浮提示带主进程给的错误原因。 */
          <span className="st-ch-words" title={`统计失败：${c.readError}`}>统计失败</span>
        ) : (
          <span className="st-ch-words">{c.words ? formatCount(c.words) : '待写'}</span>
        )}
        {/* 批量选章时行尾不摆铅笔/垃圾桶：这一态点整行就是选中，两个小按钮只会让人点错 */}
        {!picking && (
          <>
            <button
              className="st-ch-edit"
              title={`改第 ${c.n} 章的章名`}
              aria-label={`改第 ${c.n} 章的章名`}
              onClick={(e) => {
                e.stopPropagation()
                setRenaming({ n: c.n, draft: c.title || '' })
              }}
            >
              <Pencil size={11} />
            </button>
            <button
              className="st-ch-del"
              title="删除这一章"
              aria-label={`删除第 ${c.n} 章`}
              onClick={(e) => { e.stopPropagation(); void deleteChapter(c) }}
            >
              <Trash2 size={11} />
            </button>
          </>
        )}
      </div>
    )
  }

  const toggleVolume = (index: number) => {
    setCollapsed(prev => {
      const next = new Set(prev)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  return (
    <div className="st-pane">
      <div className="st-pane-scroll">
        {/* 「全部章节」的栏头：标题在左，章数在右，批量操作紧跟章数。
            不再单独摆「全部 N 章」，也不在下面重复章节数。 */}
        {chapters.length > 0 && (
          <div className="st-vol-head st-vol-head--static st-list-head">
            <span className="st-vol-title">全部章节</span>
            <span className="st-vol-meta">{chapters.length} 章</span>
            {!picking && (
              <button
                className="st-list-batch"
                title="批量选章（多了可以一次删）"
                onClick={() => { setPicking(true); setPicked(new Set()) }}
              >
                批量
              </button>
            )}
          </div>
        )}
        {error && <p className="st-note st-note--warn">{error}</p>}
        {loading && chapters.length === 0 && <p className="st-note">正在读书稿…</p>}

        {!loading && chapters.length === 0 && volumes.length === 0 && (
          <div className="st-empty st-empty--tight">
            <p className="st-empty-title">还没有章节</p>
            <p className="st-empty-note">
              点下面的「新建章节」建第一张纸；也可以跟{assistantName}说一句，让它按大纲开写。
            </p>
          </div>
        )}

        {volumes.map((v) => {
          const open = !collapsed.has(v.index)
          const list = byVolume.buckets[v.index] ?? []
          return (
            <section className="st-vol" key={v.index}>
              <button
                className="st-vol-head"
                onClick={() => toggleVolume(v.index)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setVolMenu({ x: e.clientX, y: e.clientY, vol: v })
                }}
                title={v.from !== null && v.to !== null ? `第 ${v.from}-${v.to} 章（右键可改 / 删这一卷）` : '右键可改 / 删这一卷'}
              >
                <ChevronRight size={12} className={`st-caret${open ? ' is-open' : ''}`} />
                <span className="st-vol-title">{v.title}</span>
                {v.name && <span className="st-vol-name">《{v.name}》</span>}
                <span className="st-vol-meta">{volumeMeta(v)}</span>
              </button>
              {/* 卷头右侧的 ⋯：卷是书稿骨架，改区间/删卷必须能点到，不能只有右键（很多人不用右键） */}
              <button
                className="st-vol-more"
                title="这一卷：改名 / 改区间 / 删除"
                aria-label={`${v.title}的更多操作`}
                onClick={(e) => {
                  e.stopPropagation()
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  setVolMenu({ x: r.right - 160, y: r.bottom + 2, vol: v })
                }}
              >
                <MoreHorizontal size={13} />
              </button>
              {open && list.map(renderChapter)}
              {open && list.length === 0 && (
                <p className="st-vol-hint">
                  {/* 卷标题右边已经写了「第 41-90 章 · 待写」，这里不再重复区间 ——
                      同一句话连写两遍，读者会以为第二行是另一件事。 */}
                  {v.from !== null && v.to !== null
                    ? '这一卷还没开写'
                    : '这一卷没写章号区间（在卷纲里补「（第几-几章）」）'}
                </p>
              )}
            </section>
          )
        })}

        {/* 没有卷时：章直接列在「全部章节」栏头下面，不再包一层同名的小节
            （同一句话写两遍，作者的原话是「冗余」）。
            有卷时才需要「未分卷」这一栏——它说的是"这些章不在任何卷的区间里"。 */}
        {byVolume.orphans.length > 0 && (
          volumes.length > 0 ? (
            <section className="st-vol">
              <div className="st-vol-head st-vol-head--static">
                <span className="st-vol-title">未分卷</span>
                <span className="st-vol-meta">{byVolume.orphans.length} 章</span>
              </div>
              {byVolume.orphans.map(renderChapter)}
              <p className="st-vol-hint">
                这些章的章号不在任何一卷的区间里。在卷纲里把区间补上，它们就会归到对应卷下。
              </p>
            </section>
          ) : (
            <div className="st-vol">{byVolume.orphans.map(renderChapter)}</div>
          )
        )}
      </div>

      <footer className="st-pane-foot">
        {picking ? (
          /* 批量态：底部整条换成"选了几章 + 全选 + 删除 + 取消"。
             章节上百时逐行点垃圾桶不现实，这是唯一的批量入口。 */
          <div className="st-foot-batch">
            <span className="st-foot-batch-count">已选 {picked.size} 章</span>
            <button
              className="st-foot-batch-link"
              onClick={() => setPicked(prev => prev.size === chapters.length ? new Set() : new Set(chapters.map(c => c.n)))}
            >
              {picked.size === chapters.length ? '全不选' : '全选'}
            </button>
            <button
              className="st-foot-batch-del"
              disabled={picked.size === 0}
              onClick={() => void deletePicked()}
            >
              <Trash2 size={12} /> 删除
            </button>
            <button className="st-foot-batch-link" onClick={() => { setPicking(false); setPicked(new Set()) }}>取消</button>
          </div>
        ) : (
          <>
            {/* 不挂 title：按钮上已经写着「新建章节」，悬浮再弹一句"新建一章…"是多余信息 */}
            <button className="st-foot-new" aria-label="新建章节" onClick={() => void newChapter()}>
              <Plus size={13} strokeWidth={2} />
              新建章节
            </button>
            {/* 新建卷单独给个按钮：卷是书稿层的骨架，藏进「⋯」里没人找得到，
                而它恰恰是「先立卷、再往里填章」的第一步。 */}
            <button
              className="st-foot-icon"
              title="新建卷（追加到卷纲.md）"
              aria-label="新建卷"
              onClick={() => setVolumeDialog(true)}
            >
              <Layers size={14} strokeWidth={1.7} />
            </button>
            {/* 回收站：只有在有东西可捞的时候才出现。空的时候放个灰按钮，
                既是噪音，又让人误以为删掉的东西还在某处等着。 */}
            {trashCount > 0 && (
              <button
                className="st-foot-icon"
                title={`回收站（${trashCount} 章，可恢复）`}
                aria-label="回收站"
                onClick={() => setTrashOpen(true)}
              >
                <ArchiveRestore size={14} strokeWidth={1.7} />
              </button>
            )}
          </>
        )}
        {/* 写作统计不在这里放第二个入口：它是活动栏的一页（StatsPane），
            同一个页面两个按钮＝两处高亮可能不一致。 */}
        {/* 底部不再放 ⋯ 菜单：其中的「新建章节 / 新建卷」与左侧两个按钮重复，
            「打开卷纲 / 在文件夹中打开」在资料页签与上层菜单里已有。 */}
      </footer>

      {volMenu && (
        <ContextMenu
          entries={[
            {
              id: 'edit-vol',
              label: '改这一卷（卷名 / 区间）',
              icon: <PenLine size={13} />,
              run: () => setEditVol(volMenu.vol),
            },
            {
              id: 'new-chapter',
              label: '新建章节',
              icon: <Plus size={13} />,
              run: () => void newChapter(),
            },
            { id: 'd', rule: 'divider' },
            {
              id: 'del-vol',
              label: '删除这一卷',
              icon: <Trash2 size={13} />,
              danger: true,
              run: () => void deleteVolume(volMenu.vol),
            },
          ]}
          position={{ x: volMenu.x, y: volMenu.y }}
          onClose={() => setVolMenu(null)}
        />
      )}

      {editVol && (
        <EditVolumeDialog
          open
          volume={editVol}
          onClose={() => setEditVol(null)}
          onSaved={async () => {
            setEditVol(null)
            if (currentProject) await refresh(currentProject.path)
          }}
        />
      )}

      {volumeDialog && (
        <NewVolumeDialog
          open={volumeDialog}
          defaultFrom={volumeGap.from}
          defaultTo={volumeGap.to}
          orphanBefore={firstOrphan}
          volumes={volumes.map(v => ({ title: v.title, from: v.from, to: v.to }))}
          onClose={() => setVolumeDialog(false)}
          onCreated={async () => {
            setVolumeDialog(false)
            await refresh(currentProject.path)
          }}
        />
      )}

      {trashOpen && (
        <ChapterTrashDialog
          open
          projectPath={currentProject.path}
          onClose={() => {
            setTrashOpen(false)
            void refreshTrashCount()
          }}
          onChanged={async () => {
            /* 恢复出来的章要立刻出现在树里；章号可能正好是空的，不刷新看不到 */
            await refresh(currentProject.path)
            void refreshTrashCount()
          }}
        />
      )}
    </div>
  )
}
