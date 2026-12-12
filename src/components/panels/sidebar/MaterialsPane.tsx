/**
 * MaterialsPane — 侧边栏「资料」页签。
 *
 * 内容是旧 ProjectNav 里「小说资料 + 写作」两组的**全部入口**，一个没少：
 *   世界观 / 人物库 / 卷纲 / 章节摘要 / 开工检查 / 语感锚点（样本选择+导入+改）
 *   / 拆书·扫榜 / 成稿体检 / 读者眼 / 参考书（导入+看+拆这本）
 * 只是换了一层壳：分组标题、行右侧的「值」、展开区用缩进，不再挤成一片。
 *
 * 为什么把这两组从「目录」里搬出来：
 *   目录页每天要点几十次（第 3 章、第 27 章），资料页一周点两次（改世界观）。
 *   混在一列时，资料那七行永远压在章节上面，章节一多就要往下滚。
 *   分开之后，目录里只有书稿，资料里只有设定。
 *
 * 所有 "fs:write-file 失败是返回 {success:false} 不抛错" 的判据原样保留——
 *   这是历史上真丢过数据的地方（见 ProjectNav 里的注释）。
 */
import { useCallback, useEffect, useState } from 'react'
import {
  Globe, Users, BookOpen, Layers, Compass, ClipboardCheck, FolderOpen,
  Stethoscope, ScanEye, ListChecks, Bookmark, FileText, MessageSquare,
  PenTool, Sparkles,
} from 'lucide-react'
import { useProjectStore } from '../../../stores/project-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useAgentStore } from '../../../stores/agent-store'
import { useAssistantName } from '../../../stores/assistant-store'
import { useManuscriptStore } from '../../../stores/manuscript-store'
import { host } from '../../../services/ipc-client'
import {
  BOOK_DOCS, BOOK_DOC_GROUPS, bookDocPath,
  type BookDocDef, type BookDocName,
} from '../../../shared/book-docs'
import { confirm } from '../../ui/feedback'
import { formatWords } from '../../ui/format-count'

interface ReportItem {
  name: string
  path: string
  rel: string
  kind: '拆书' | '扫榜'
}

/**
 * 每份资料的图标。清单不在这里——它在 shared/book-docs.ts，
 * 这里只管「长什么样」，不然加一份资料又要在两个文件里各写一行。
 */
const DOC_ICONS: Record<BookDocName, typeof FileText> = {
  世界观: Globe,
  人物库: Users,
  素材库: Sparkles,
  创作罗盘: Compass,
  全书大纲: BookOpen,
  卷纲: Layers,
  细纲: ListChecks,
  章节摘要: FileText,
  伏笔: Bookmark,
  文风记忆: PenTool,
  角色语气档案: MessageSquare,
}

export default function MaterialsPane() {
  const assistantName = useAssistantName()
  const project = useProjectStore(s => s.currentProject)
  const base = (project?.path ?? '').replace(/\\/g, '/')
  // 订阅章表：开工检查要「下一章」，三件体检要「最后一章有正文的」，
  // 都得随章表变化重算，不能等到点击时再从 getState 里捞一个过期的号
  const chapters = useManuscriptStore(s => s.chapters)

  const [md, setMd] = useState<Partial<Record<BookDocName, string>>>({})
  const [anchor, setAnchor] = useState('')
  const [samples, setSamples] = useState<string[]>([])
  const [bookCount, setBookCount] = useState(0)
  const [loaded, setLoaded] = useState(false)

  const [open, setOpen] = useState({ anchor: false, reports: false, books: false })
  const [reports, setReports] = useState<ReportItem[]>([])
  const [books, setBooks] = useState<string[]>([])
  const [error, setError] = useState('')
  const [anchorError, setAnchorError] = useState('')
  const [busy, setBusy] = useState('')
  /** 刚发出去的体检项：1.5s 内禁用，挡住连点发三条一样的消息 */
  const [sentKey, setSentKey] = useState('')

  const refresh = useCallback(async () => {
    if (!base) return
    try {
      /* 资料的行、字数、细纲的章表，全从文件读——不做第二份状态。
         11 个文件一次并发读，比按行各读一次稳（少一次竞态就少一次「字数还是旧的」）。 */
      const [docRes, auxRes] = await Promise.all([
        Promise.all(BOOK_DOCS.map(def =>
          host.invoke('fs:read-file', bookDocPath(base, def.name)).catch(() => null)
        )),
        Promise.all([
          host.invoke('fs:read-file', `${base}/.wuqiao/anchor.json`).catch(() => null),
          host.invoke('fs:list-dir', `${base}/风格样本`).catch(() => []),
          host.invoke('fs:list-dir', `${base}/参考书`).catch(() => []),
        ]),
      ])
      const [anchorRes, sampleRes, bookRes] = auxRes
      let anchorFile = ''
      try {
        const parsed = JSON.parse((anchorRes as { content?: string })?.content || '{}')
        if (parsed && typeof parsed.file === 'string') anchorFile = parsed.file
      } catch { /* 没指定 / 文件坏了都当跟随上一章 */ }
      const sampleList = (Array.isArray(sampleRes) ? sampleRes : []) as Array<{ name?: string }>
      const bookList = (Array.isArray(bookRes) ? bookRes : []) as Array<{ name?: string }>

      const next: Partial<Record<BookDocName, string>> = {}
      BOOK_DOCS.forEach((def, i) => {
        next[def.name] = (docRes[i] as { content?: string } | null)?.content || ''
      })
      setMd(next)

      setAnchor(anchorFile)
      setSamples(sampleList.map(n => n?.name || '').filter(f => /\.(md|txt)$/i.test(f)).sort())
      setBookCount(bookList.filter(n => /\.(md|txt)$/i.test(n?.name || '') && !/^说明\./.test(n.name || '')).length)
      setLoaded(true)
    } catch { /* 单次读失败保持上一份 */ }
  }, [base])

  useEffect(() => { void refresh() }, [refresh])

  // 助手改设定文件 → 这里跟着变（字数/卷名都会变）
  useEffect(() => {
    if (!base) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = host.on('fs:project-changed', () => {
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => { void refresh() }, 400)
      })
    return () => { if (timer) clearTimeout(timer); off() }
  }, [base, refresh])

  /**
   * 打开一份小说资料（filePath 一并给出：EditorArea 靠它预读，首屏不留白）。
   * 细纲和世界观 / 人物库一样，就是一个完整的 Markdown 文件——点开即可读、即可改，
   * 不再在侧栏里拆章、也不再自动滚到某一节。
   */
  const openDoc = (def: BookDocDef) => {
    useEditorStore.getState().openTab({
      id: `doc:${def.name}`,
      name: def.name,
      type: 'book-doc',
      doc: def.name,
      filePath: bookDocPath(base, def.name),
    })
  }

  const chooseAnchor = useCallback(async (file: string) => {
    if (!base) return
    const r = await host.invoke('fs:write-file', `${base}/.wuqiao/anchor.json`, JSON.stringify({ file, updatedAt: new Date().toISOString() }, null, 2)) as { success?: boolean; error?: string }
    if (!r?.success) { setAnchorError(`锚点没写进去：${r?.error || '未知错误'}`); return }
    setAnchorError('')
    setOpen(o => ({ ...o, anchor: false }))
    await refresh()
  }, [base, refresh])

  const importSamples = async () => {
    setAnchorError('')
    setBusy('samples')
    try {
      const res = (await host.invoke('samples:import', base)) as
        | { success?: boolean; canceled?: boolean; copied?: string[]; failed?: string[]; error?: string } | null
      if (res?.canceled) return
      await refresh()
      setOpen(o => ({ ...o, anchor: true }))
      if (!res?.success) setAnchorError(res?.error || `没导进来：${(res?.failed || []).join('、') || '未知原因'}`)
      else if (res.failed?.length) setAnchorError(`这几个没导进来：${res.failed.join('、')}`)
    } catch (e) {
      setAnchorError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }

  const openSample = async (name: string) => {
    const abs = `${base}/风格样本/${name}`
    const res = (await host.invoke('fs:read-file', abs)) as { success?: boolean; content?: string; error?: string } | null
    if (!res || res.success === false || typeof res.content !== 'string') {
      setAnchorError(`读不出来：${res?.error || '空文件'}`)
      return
    }
    useEditorStore.getState().openTab({ id: `风格样本/${name}`, name, type: 'md-file', filePath: abs, content: res.content } as never)
  }

  const toggleReports = async () => {
    if (open.reports) { setOpen(o => ({ ...o, reports: false })); return }
    setError('')
    const list: ReportItem[] = []
    for (const kind of ['拆书', '扫榜'] as const) {
      const nodes = (await host.invoke('fs:list-dir', `${base}/${kind}`).catch(() => [])) as Array<{ name?: string }>
      for (const n of nodes || []) {
        if (!/\.md$/i.test(n?.name || '')) continue
        list.push({ name: n.name as string, path: `${base}/${kind}/${n.name}`, rel: `${kind}/${n.name}`, kind })
      }
    }
    list.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === '拆书' ? -1 : 1))
    setReports(list)
    if (list.length === 0) {
      setError('还没有拆解报告')
    }
    setOpen(o => ({ ...o, reports: true }))
  }

  const openReport = async (r: ReportItem) => {
    const res = await host.invoke('fs:read-file', r.path) as { success?: boolean; content?: string; error?: string }
    if (res?.success === false || typeof res?.content !== 'string') {
      setError(`读不出来：${res?.error || '文件为空'}`)
      return
    }
    useEditorStore.getState().openTab({
      id: r.rel, name: r.name.replace(/\.md$/i, ''), type: 'arch-file', filePath: r.path, content: res.content,
    } as never)
  }

  const reportAsAnchor = async (r: ReportItem) => {
    const res = await host.invoke('fs:write-file', `${base}/.wuqiao/anchor.json`, JSON.stringify({ file: r.rel, updatedAt: new Date().toISOString() }, null, 2)) as { success?: boolean; error?: string }
    if (!res?.success) { setError(`设锚点失败：${res?.error || '未知原因'}`); return }
    setError('')
    await refresh()
  }

  const listBooks = useCallback(async () => {
    const nodes = (await host.invoke('fs:list-dir', `${base}/参考书`).catch(() => [])) as Array<{ name?: string }>
    setBooks((nodes || []).map(n => n?.name || '').filter(f => /\.(txt|md)$/i.test(f)).sort())
  }, [base])

  const importBooks = async () => {
    setError('')
    setBusy('books')
    try {
      /* 选文件与复制都在主进程完成：渲染层 fs:read-file 有目录白名单，
       * 桌面上选中的参考书会被拒绝，然后显示成人人都会遇到的"没导进来"。 */
      const r = (await host.invoke('materials:import-books')) as {
        success?: boolean; canceled?: boolean; copied?: string[]; failed?: string[]; error?: string
      } | null
      if (r?.canceled) return
      if (!r?.success) {
        setError(r?.error || '没有文件被导入')
        return
      }
      await listBooks()
      setOpen(o => ({ ...o, books: true }))
      await refresh()
      if (r.failed?.length) setError(`这几本没导进来：${r.failed.join('、')}（可能在别处被占用）`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }

  const openBookFile = async (name: string) => {
    const abs = `${base}/参考书/${name}`
    const res = (await host.invoke('fs:read-file', abs)) as { success?: boolean; content?: string; error?: string } | null
    if (!res || res.success === false || typeof res.content !== 'string') {
      setError(`读不出来：${res?.error || '空文件'}`)
      return
    }
    useEditorStore.getState().openTab({ id: `参考书/${name}`, name, type: 'arch-file', filePath: abs, content: res.content } as never)
  }

  const deconstruct = (name: string) => {
    void useAgentStore.getState().submit(
      `用 novel_deconstruct path="参考书/${name}" 拆这本书，只写结构和手法，不要搬运原文。` +
        '报告落 拆书/ 下，然后告诉我要不要拿它的文风当锚点。',
    )
  }

  const needProject = !project

  // 开工检查看「下一章」，三件体检看「最后一章有正文的」——都从订阅到的章表算
  const nextN = chapters.reduce((m, c) => Math.max(m, c.n), 0) + 1
  const written = chapters.filter(c => c.words > 0)
  const checkN = written.length ? written[written.length - 1].n : 0

  if (needProject) {
    return (
      <div className="st-pane">
        <div className="st-empty">
          <p className="st-empty-title">还没有打开小说</p>
        </div>
      </div>
    )
  }

  const wordOf = (s: string) => (s || '').length

  return (
    <div className="st-pane">
      <div className="st-pane-scroll">
        {/* 资料按写作流程分组：设定 → 规划 → 进度 → 声音。
            这里列的不是「文件夹」，是「写章时 AI 会读的每一份」——
            以前只列了 4 份，大纲/细纲/伏笔/文风/语气/素材/罗盘 全都看不见。 */}
        {BOOK_DOC_GROUPS.map(group => (
          <div key={group}>
            <p className="st-section-title">{group}</p>
            {BOOK_DOCS.filter(def => def.group === group).map(def => {
              const Icon = DOC_ICONS[def.name]
              const text = md[def.name] || ''
              const meta = !loaded
                ? '…'
                : (text.trim() ? formatWords(wordOf(text)) : '未写')
              return (
                <button
                  key={def.name}
                  className="st-row"
                  title={def.hint}
                  onClick={() => openDoc(def)}
                >
                  <Icon size={13} className="st-row-icon" />
                  <span className="st-row-name">{def.name}</span>
                  <span className="st-row-meta">{meta}</span>
                </button>
              )
            })}
          </div>
        ))}

        <p className="st-section-title">写作</p>

        {/* 语感锚点：锚点决定语感，规则只做约束——先给样本，再谈规则 */}
        <button
          className="st-row"
          aria-expanded={open.anchor}
          title={anchor ? `锚点：${anchor}\n写正文时带前 1200 字当语感参照` : '还没指定锚点——现在每章跟「上一章结尾原文」学'}
          onClick={() => setOpen(o => ({ ...o, anchor: !o.anchor }))}
        >
          <Compass size={13} className="st-row-icon" />
          <span className="st-row-name">语感锚点</span>
          <span className={`st-row-meta${anchor ? ' is-accent' : ''}`}>
            {anchor ? anchor.replace(/^风格样本\//, '').replace(/^拆书\//, '') : samples.length ? '未指定·有样本' : '跟随上一章'}
          </span>
        </button>
        {open.anchor && (
          <div className="st-sub">
            <button className="st-sub-item" onClick={() => void chooseAnchor('')}>
              <span className={anchor ? '' : 'is-accent'}>跟随上一章（不用指定）</span>
            </button>
            <button className="st-sub-item is-accent" disabled={busy === 'samples'} onClick={() => void importSamples()}>
              {busy === 'samples' ? '导入中…' : '+ 导入样本（.md / .txt）'}
            </button>
            {samples.map(name => {
              const rel = `风格样本/${name}`
              const active = anchor === rel
              return (
                <div key={name} className="st-sub-line">
                  <button className="st-sub-item st-ellipsis" title={active ? '现在就是它' : `用《${name}》当语感锚点`} onClick={() => void chooseAnchor(rel)}>
                    <span className={active ? 'is-accent' : ''}>{active ? '✓ ' : ''}{name}</span>
                  </button>
                  <button className="st-sub-mini" title="打开并编辑这段样本" onClick={() => void openSample(name)}>改</button>
                </div>
              )
            })}
            {anchorError && <p className="st-note st-note--warn">{anchorError}</p>}
          </div>
        )}

        <button
          className="st-row"
          title="开写前检查：大纲/世界观/人物库/伏笔账/卷纲/细纲/锚点，缺的会用提问卡片列出来"
          onClick={async () => {
            const n = nextN
            const ok = await confirm(
              `让${assistantName}检查第 ${n} 章能不能开写？\n\n它会读：大纲、世界观、人物库、伏笔账、卷纲、第 ${n} 章细纲、语感锚点。缺的项会用提问卡片列成选项，不会自己猜着补。`,
              { title: '开工检查', confirmText: '检查', cancelText: '先不查' },
            )
            if (!ok) return
            void useAgentStore.getState().submit(
              `用 novel_preflight 检查第 ${n} 章能不能开写，缺什么列出来；缺的项用 question 给我选项。`,
            )
          }}
        >
          <ClipboardCheck size={13} className="st-row-icon" />
          <span className="st-row-name">开工检查</span>
          <span className="st-row-meta">开写前过一遍</span>
        </button>

        {/* 两项只读体检：只问一句、不改稿。目标章节写在行右侧，
            不写出来用户点完不知道查的是哪一章。
            「复查本章」已删：它只会再报一遍字数额度/红线，对作者没有决策价值。 */}
        {([
          { key: 'consistency', icon: Stethoscope, label: '成稿体检', confirmText: '开始体检', hint: '对不上的地方（一次模型调用）', msg: (n: number) => `用 novel_consistency chapter=${n} withLLM=true 体检第 ${n} 章，只报对不上的地方（每条带原文），不要改稿。` },
          { key: 'review', icon: ScanEye, label: '读者眼', confirmText: '开始看', hint: '哪里想跳读（一次模型调用）', msg: (n: number) => `用 novel_review chapter=${n} 以读者视角评第 ${n} 章：哪段想跳读、哪句出戏、想不想看下一章，每条带原文，不要改稿。` },
        ] as const).map(r => {
          const Icon = r.icon
          const ok = checkN > 0
          return (
            <button
              key={r.key}
              className="st-row"
              disabled={!ok || sentKey === r.key}
              aria-label={ok ? `${r.label}：查第 ${checkN} 章，${r.hint}` : `${r.label}：还没有正文可查`}
              title={ok ? `${r.label} · 查第 ${checkN} 章 · ${r.hint}\n只读不改稿` : '先写一章正文，体检才有对象'}
              onClick={async () => {
                if (!ok || sentKey === r.key) return
                /* 和「开工检查」一样，发消息前先让人确认一次：
                   这几项都会真发一条消息给${assistantName}，误点也会占一轮对话。
                   先把按钮锁住，避免确认框还开着又点出第二个。 */
                setSentKey(r.key)
                const confirmed = await confirm(
                  `让${assistantName}${r.label}第 ${checkN} 章？\n\n${r.hint}。只读不改稿，结果直接列在对话里。`,
                  { title: r.label, confirmText: r.confirmText, cancelText: '先不查' },
                )
                if (!confirmed) { setSentKey(''); return }
                setTimeout(() => setSentKey(k => (k === r.key ? '' : k)), 1500)
                void useAgentStore.getState().submit(r.msg(checkN))
              }}
            >
              <Icon size={13} className="st-row-icon" />
              <span className="st-row-name">{r.label}</span>
              <span className="st-row-meta">{ok ? `第 ${checkN} 章` : '还没有正文'}</span>
            </button>
          )
        })}

        {/* 「规则体检」整块已删：规则名 + 原句 + 改法挤成一团，作者读不懂，
            也不会据此改稿；写章工具内部仍会用自己的 lint 把正文问题留给助手，
            但不再在资料页摆一份给人看的明细。 */}

        <button
          className="st-row"
          aria-expanded={open.reports}
          title="拆书学写法、扫榜看题材趋势——产物都在这里，点开就读"
          onClick={() => void toggleReports()}
        >
          <BookOpen size={13} className="st-row-icon" />
          <span className="st-row-name">拆解</span>
          <span className="st-row-meta">{open.reports ? '收起' : reports.length ? `${reports.length} 份` : '查看'}</span>
        </button>
        {open.reports && (
          <div className="st-sub">
            {/* 空态要给下一步，不能只说「没有」——报告只能从参考书里拆出来 */}
            {reports.length === 0 && !error && (
              <p className="st-note">还没有拆解报告。在下面「参考书」里选一本，点「拆这本」。</p>
            )}
            {reports.map((r, i) => (
              <div key={r.path}>
                {(i === 0 || reports[i - 1].kind !== r.kind) && <p className="st-sub-head">{r.kind}</p>}
                <div className="st-sub-line">
                  <button className="st-sub-item st-ellipsis" title={r.name} onClick={() => void openReport(r)}>
                    {r.name.replace(/\.md$/i, '')}
                  </button>
                  {r.kind === '拆书' && /-文风\.md$/i.test(r.name) && (
                    <button className="st-sub-mini is-accent" title="把这份文风设为语感锚点，下一章照着它写" onClick={() => void reportAsAnchor(r)}>当锚点</button>
                  )}
                </div>
              </div>
            ))}
            {error && <p className="st-note">{error}</p>}
          </div>
        )}

        <button
          className="st-row"
          aria-expanded={open.books}
          title="导进 txt / md 原著当拆书原料；导进来点「拆这本」才分析"
          onClick={() => { setOpen(o => ({ ...o, books: !o.books })); void listBooks() }}
        >
          <FolderOpen size={13} className="st-row-icon" />
          <span className="st-row-name">参考书</span>
          <span className="st-row-meta">{bookCount ? `${bookCount} 本` : '未导入'}</span>
        </button>
        {open.books && (
          <div className="st-sub">
            <button className="st-sub-item is-accent" disabled={busy === 'books'} onClick={() => void importBooks()}>
              {busy === 'books' ? '导入中…' : '+ 导入参考书'}
            </button>
            {books.map(b => (
              <div key={b} className="st-sub-line">
                <button className="st-sub-item st-ellipsis" title="点开看正文" onClick={() => void openBookFile(b)}>{b}</button>
                <button className="st-sub-mini is-accent" title={`让${assistantName}拆这本：结构/节奏/爽点/人物/钩子，产物进 拆书/`} onClick={() => deconstruct(b)}>拆这本</button>
              </div>
            ))}
            {/* 版权：只放自己有权使用的书（自己买的、公版）。不做任何自动抓取/搜集。 */}
            <p className="st-note">只放自己有权用的书（买的或公版），不要放别人的书。</p>
          </div>
        )}
      </div>
    </div>
  )
}
