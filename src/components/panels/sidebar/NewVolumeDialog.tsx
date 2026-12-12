/**
 * NewVolumeDialog — 新建卷。
 *
 * 写盘只有一件事：往 `小说资料/卷纲.md` 末尾追加一行
 *   `## 第二卷《长夜》（第31-60章）`
 *
 * 为什么区间必须填「结束章」：
 *   助手工具（novel-core 的 volumeOf）靠 `（第A-B章）` 判「第 N 章属于哪一卷」。
 *   写「第31章起」它认不出来，这一卷就会在 AI 那边等于不存在——
 *   分卷只对界面生效，等于白分。所以这里宁可让作家多填一个数字。
 *
 * 为什么默认 30 章：
 *   网文一卷 20–40 章是常见区间，30 是中间值。填错也不要紧——
 *   卷纲是可编辑文档，改区间跟改正文一样简单。
 */
import { useEffect, useMemo, useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription } from '../../ui/Dialog'
import { Button } from '../../ui/Button'
import { useProjectStore } from '../../../stores/project-store'
import { useAssistantName } from '../../../stores/assistant-store'
import { host } from '../../../services/ipc-client'
import { toast } from '../../ui/feedback'
import { numToCn } from '../../../services/volume-numeral'

interface Props {
  open: boolean
  /** 默认起始章 = 章号轴上最靠前的缺口（与主进程 firstVolumeGap 同一判据） */
  defaultFrom: number
  /** 默认结束章 = 同一段缺口的末尾 */
  defaultTo: number
  /** 已有卷（按卷纲顺序）：用来算"这一卷插在第几卷、后面卷号顺延" */
  volumes: { title: string; from: number | null; to: number | null }[]
  /** 现在还没落进任何卷的最靠前那一章（0 = 没有孤儿章）。
   *  起点越过它就要当场提醒，否则建完那一章继续挂在「未分卷」。 */
  orphanBefore?: number
  onClose: () => void
  onCreated: (heading: string) => void | Promise<void>
}

export default function NewVolumeDialog({ open, defaultFrom, defaultTo, volumes, orphanBefore = 0, onClose, onCreated }: Props) {
  const assistantName = useAssistantName()
  const project = useProjectStore(s => s.currentProject)
  const [name, setName] = useState('')
  const [from, setFrom] = useState(String(defaultFrom))
  const [to, setTo] = useState(String(defaultTo))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // 每次打开都按当前章号重算默认值：上次填的值留着没意义（章号已经变了）
  useEffect(() => {
    if (!open) return
    setFrom(String(defaultFrom))
    setTo(String(defaultTo))
    setName('')
    setError('')
  }, [open, defaultFrom, defaultTo])

  const fromNum = Number(from) || 0
  const toNum = Number(to) || 0
  const invalid = useMemo(() => {
    if (fromNum < 1) return '起始章要 ≥ 1'
    if (toNum < fromNum) return '结束章不能小于起始章'
    return ''
  }, [fromNum, toNum])

  /* 这一卷会排第几：区间起点在它前面的卷有几卷。卷号按区间顺序排，
     不按"文件里最大卷号 + 1"——前面补进来的就是第一卷。 */
  const insertPos = useMemo(
    () => volumes.filter(v => v.from !== null && v.from < fromNum).length,
    [volumes, fromNum],
  )
  const previewIndex = insertPos + 1
  const before = volumes[insertPos] ?? null

  const submit = async () => {
    /* busy 守卫必须在**这里**，不能只靠按钮 disabled：
       state 更新到按钮变灰之间有一次同步窗口，连点两下会往卷纲里写两行
       （实测过一次点出「第五卷」「第六卷」两条区间一样的卷）。 */
    if (busy || !project || invalid) return
    setBusy(true)
    setError('')
    try {
      const res = await host.invoke('volume:create', project.path, { name: name.trim(), from: fromNum, to: toNum })
      if (!res?.success) {
        setError(res?.error || '没写进卷纲')
        return
      }
      toast.success(`已新建${res.heading ? `「${res.heading.replace(/^##\s*/, '')}」` : '一卷'}`)
      await onCreated(res.heading || '')
    } catch (e: unknown) {
      /* invoke 被拒（主进程/白名单是旧版）不是"没反应"，要说出来 */
      setError(`没写进卷纲：${e instanceof Error ? e.message : String(e)}（主进程可能是旧版本，重启应用）`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => { if (!v && !busy) onClose() }}>
      <DialogContent className="max-w-[420px]">
        <DialogHeader>
          <DialogTitle>新建一卷</DialogTitle>
          <DialogDescription>
            会写进「小说资料 / 卷纲.md」，按章号区间插到对应位置。{assistantName}写章时按这个区间判断「这一章属于哪一卷」。
          </DialogDescription>
        </DialogHeader>

        <div className="px-6 py-4 flex flex-col gap-3">
          <label className="st-field">
            <span className="st-field-label">卷名（可以不填）</span>
            <input
              className="st-input"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="例如：长夜"
              autoFocus
              maxLength={24}
            />
          </label>
          <div className="flex gap-3">
            <label className="st-field flex-1">
              <span className="st-field-label">起始章</span>
              <input
                className="st-input"
                type="number"
                min={1}
                value={from}
                onChange={e => setFrom(e.target.value)}
              />
            </label>
            <label className="st-field flex-1">
              <span className="st-field-label">结束章</span>
              <input
                className="st-input"
                type="number"
                min={1}
                value={to}
                onChange={e => setTo(e.target.value)}
              />
            </label>
          </div>
          {/* 起点越过了还没归属的章：现在就说，别等建完让作者去「未分卷」里找。
              一键改的是"把缺口补进这一卷"（到下一卷开头前 1 章），不是随便凑区间。 */}
          {orphanBefore > 0 && fromNum > orphanBefore && (
            <div className="st-hint" style={{ color: 'var(--color-warning, #d9a441)' }}>
              第 {orphanBefore} 章不会进这一卷，还会挂在「未分卷」。
              <button
                type="button"
                className="st-sub-item is-accent"
                style={{ marginLeft: 6, display: 'inline' }}
                onClick={() => {
                  setFrom(String(orphanBefore))
                  setTo(String(Math.max(orphanBefore, fromNum - 1)))
                }}
              >
                改成第 {orphanBefore}–{Math.max(orphanBefore, fromNum - 1)} 章
              </button>
            </div>
          )}
          <p className="st-hint">
            {before
              ? `会插在「${before.title}」前面，卷号按区间顺序排，它和后面的卷各顺延一位。`
              : volumes.length
                ? '接在最后一卷后面——卷是按区间分的，不看已经写到第几章。'
                : '这是第一卷：卷区间是规划，第 1 卷写 1-30，就代表这 30 章都归它。'}
          </p>
          <p className="st-hint">
            写入的标题：
            <code className="st-code">
              ## {`第${numToCn(previewIndex) || '?'}卷${name.trim() ? `《${name.trim()}》` : ''}（第${fromNum || '?'}-${toNum || '?'}章）`}
            </code>
          </p>
          {(error || invalid) && <p className="st-error">{error || invalid}</p>}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
          <Button onClick={() => void submit()} disabled={busy || !!invalid}>
            {busy ? '写入中…' : '建这一卷'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
