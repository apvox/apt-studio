/**
 * 章节回收站：被删的章都在这儿，能恢复、能永久删、能按天数自动清。
 *
 * 为什么要有这个面板：删章从 起一律进 `.wuqiao-trash/chapters/`，
 * 但没有入口的时候，「可恢复」只对会翻文件夹的人成立。恢复入口是回收站
 * 这个设计的一半，另一半是清理策略——不然它只是个慢慢变大的垃圾堆。
 *
 * 所有磁盘动作都在主进程（chapter:trash-*），这里只管展示与确认。
 */
import { useCallback, useEffect, useState } from 'react'
import { RotateCcw, Trash2, Undo2 } from 'lucide-react'
import { host } from '../../services/ipc-client'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { confirm, toast } from '../ui/feedback'
import type { ChapterTrashItem } from '../../shared/ipc-channels'

type ChapterTrashDialogProps = Readonly<{
  open: boolean
  projectPath: string
  onClose: () => void
  /** 恢复或永久删之后通知外面刷新章节树（章号可能被重新占用） */
  onChanged: () => void
}>

const RETENTION_OPTIONS = [
  { days: 0, label: '永不自动清理' },
  { days: 7, label: '保留 7 天' },
  { days: 30, label: '保留 30 天' },
  { days: 90, label: '保留 90 天' },
  { days: 365, label: '保留 1 年' },
]

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '空文件'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatWhen(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '时间未知'
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 一行怎么称呼：章号 + 章名优先，缺哪个用哪个 */
function entryLabel(item: ChapterTrashItem): string {
  if (item.chapterNumber && item.title) return `第 ${item.chapterNumber} 章 · ${item.title}`
  if (item.chapterNumber) return `第 ${item.chapterNumber} 章`
  if (item.title) return item.title
  return item.originalFile
}

export default function ChapterTrashDialog({ open, projectPath, onClose, onChanged }: ChapterTrashDialogProps) {
  const [items, setItems] = useState<ChapterTrashItem[]>([])
  const [retentionDays, setRetentionDays] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!projectPath) return
    setLoading(true)
    try {
      const res = await host.invoke('chapter:trash-list', projectPath)
      setItems(res.items)
      setRetentionDays(res.retentionDays)
      if (!res.ok && res.error) toast.error(res.error)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [projectPath])

  /* 面板每打开一次挂载一次（父级用 `{trashOpen && …}` 控制），
     所以这里直接取数，不用再盯着 open 变化。 */
  useEffect(() => {
    if (!open || !projectPath) return
    let alive = true
    void host
      .invoke('chapter:trash-list', projectPath)
      .then(res => {
        if (!alive) return
        setItems(res.items)
        setRetentionDays(res.retentionDays)
        setLoading(false)
        if (!res.ok && res.error) toast.error(res.error)
      })
      .catch((e: unknown) => {
        if (!alive) return
        setLoading(false)
        toast.error(e instanceof Error ? e.message : String(e))
      })
    return () => {
      alive = false
    }
  }, [open, projectPath])

  const restore = async (item: ChapterTrashItem) => {
    setBusy(item.trashName)
    try {
      const res = await host.invoke('chapter:trash-restore', projectPath, item.trashName)
      if (!res.success) {
        toast.error(res.error || '恢复失败')
        return
      }
      /* 成功不弹 toast（见 feedback 里的约定），但改了名或改了章号必须说：
         用户按原章号去树里找会找不到，这不是噪音，是必要信息。 */
      if (res.renumbered) {
        toast.info(`原第 ${item.chapterNumber} 章已被新内容占用，旧稿已恢复为「${res.restoredAs}」`)
      } else if (res.renamed) {
        toast.info(`原来的「${item.originalFile}」还在，已恢复为「${res.restoredAs}」`)
      }
      onChanged()
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const removeForever = async (item: ChapterTrashItem) => {
    const ok = await confirm(
      `永久删除「${entryLabel(item)}」？\n\n这个动作不进回收站，删了找不回来。`,
      { title: '永久删除', confirmText: '永久删除', danger: true }
    )
    if (!ok) return
    setBusy(item.trashName)
    try {
      const res = await host.invoke('chapter:trash-delete', projectPath, item.trashName)
      if (!res.success) toast.error(res.error || '删除失败')
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const emptyAll = async () => {
    const total = items.length
    if (total === 0) return
    const ok = await confirm(
      `清空回收站里的 ${total} 章？\n\n这些正文会从磁盘上删掉，找不回来。`,
      { title: '清空回收站', confirmText: '全部删除', danger: true }
    )
    if (!ok) return
    setBusy('__all__')
    try {
      const res = await host.invoke('chapter:trash-empty', projectPath, 0)
      if (!res.success) toast.error(res.error || '清空失败')
      else if (res.kept) toast.warning(`删了 ${res.removed} 章，还有 ${res.kept} 章没删掉`)
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const changeRetention = async (days: number) => {
    setRetentionDays(days)
    try {
      const res = await host.invoke('config:set', { chapterTrashRetentionDays: days })
      if (!res.success) {
        toast.error(res.error || '保存保留策略失败')
        return
      }
      /* 回到列表时主进程会按新策略清一遍：这里重新拉一次，用户马上看到结果 */
      await load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => !next && onClose()}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>回收站</DialogTitle>
          <DialogDescription>
            删掉的章先放这儿，随时能捞回来。永久删除才会真正从磁盘移除。
          </DialogDescription>
        </DialogHeader>

        <div className="px-5 py-4">
          {loading && items.length === 0 ? (
            <p className="ui-label py-10 text-center text-[var(--color-text-muted)]">正在读取…</p>
          ) : items.length === 0 ? (
            <div className="py-10 text-center">
              <Undo2 size={22} className="mx-auto mb-3 text-[var(--color-text-muted)]" strokeWidth={1.5} />
              <p className="ui-label text-[var(--color-text-secondary)]">回收站是空的</p>
              <p className="ui-label mt-1 text-[var(--color-text-muted)]">删章之后会先落到这里，不会立刻消失。</p>
            </div>
          ) : (
            <ul className="max-h-[46vh] space-y-1 overflow-y-auto pr-1">
              {items.map(item => (
                <li
                  key={item.trashName}
                  className="group flex items-center gap-3 rounded-lg px-2.5 py-2 transition-colors hover:bg-[var(--color-hover)]"
                >
                  <div className="min-w-0 flex-1">
                    <p className="ui-label truncate text-[var(--color-text)]">{entryLabel(item)}</p>
                    <p className="ui-label mt-0.5 text-[var(--color-text-muted)]">
                      {formatWhen(item.deletedAt)} 删除 · {formatSize(item.size)}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="ui-label flex items-center gap-1 rounded-md px-2 py-1 text-[var(--color-text-secondary)] hover:bg-[var(--color-active)] hover:text-[var(--color-text)] disabled:opacity-50"
                    disabled={busy !== null}
                    onClick={() => void restore(item)}
                    title="恢复到章节列表"
                  >
                    <RotateCcw size={13} /> 恢复
                  </button>
                  <button
                    type="button"
                    className="flex items-center justify-center rounded-md p-1.5 text-[var(--color-text-muted)] hover:bg-[var(--color-active)] hover:text-[var(--color-error)] disabled:opacity-50"
                    disabled={busy !== null}
                    onClick={() => void removeForever(item)}
                    title="永久删除"
                    aria-label="永久删除"
                  >
                    <Trash2 size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--color-border)] px-5 py-3">
          <label className="ui-label flex items-center gap-2 text-[var(--color-text-secondary)]">
            自动清理
            <select
              className="rounded-md border border-[var(--color-border)] bg-[var(--color-panel)] px-2 py-1 text-[var(--color-text)] outline-none focus:border-[var(--color-accent)]"
              value={retentionDays}
              onChange={event => void changeRetention(Number(event.target.value))}
            >
              {RETENTION_OPTIONS.map(option => (
                <option key={option.days} value={option.days}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              className="h-8 px-3"
              disabled={items.length === 0 || busy !== null}
              onClick={() => void emptyAll()}
            >
              清空回收站
            </Button>
            <Button variant="outline" className="h-8 px-4" onClick={onClose}>
              关闭
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
