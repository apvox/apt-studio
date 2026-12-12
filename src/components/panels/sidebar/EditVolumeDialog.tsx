/**
 * EditVolumeDialog — 改一卷的「卷名 + 章号区间」。
 *
 * 只改卷纲里那一行标题（`## 第三卷《夜行》（第61-90章）`），
 * 一卷下面的规划正文一个字不动——那是作者写的东西，不是我们的数据。
 *
 * 为什么区间要能留空：
 *   刚建卷、还没想好这一卷写多少章是常态。留空就是"这一卷还没规划章节"，
 *   目录里照样显示这一卷，章按「未分卷」挂在树上——比逼着填一个假区间诚实。
 *
 * 区间撞车由主进程拒绝（`volume:update`），这里把错误原样显示出来：
 *   重叠时 `volumeOf()` 只会认前一卷，后一卷永远吃不到章，且不报错。
 */
import { useEffect, useMemo, useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription } from '../../ui/Dialog'
import { Button } from '../../ui/Button'
import { useProjectStore } from '../../../stores/project-store'
import { host } from '../../../services/ipc-client'
import { toast } from '../../ui/feedback'
import type { VolumeRow } from '../../../stores/manuscript-store'

interface Props {
  open: boolean
  volume: VolumeRow | null
  onClose: () => void
  onSaved: () => void | Promise<void>
}

export default function EditVolumeDialog({ open, volume, onClose, onSaved }: Props) {
  const project = useProjectStore(s => s.currentProject)
  const [name, setName] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open || !volume) return
    setName(volume.name || '')
    setFrom(volume.from === null ? '' : String(volume.from))
    setTo(volume.to === null ? '' : String(volume.to))
    setError('')
  }, [open, volume])

  /** 区间：两个都空 = 还没规划；只填一个 = 错，得说清楚 */
  const range = useMemo(() => {
    const a = from.trim()
    const b = to.trim()
    if (!a && !b) return { from: null as number | null, to: null as number | null, error: '' }
    if (!a || !b) return { from: null, to: null, error: '起始章和结束章要么都填，要么都空着' }
    const n1 = Number(a)
    const n2 = Number(b)
    if (!Number.isInteger(n1) || !Number.isInteger(n2) || n1 < 1) return { from: null, to: null, error: '章号要是 ≥ 1 的整数' }
    if (n2 < n1) return { from: null, to: null, error: '结束章不能小于起始章' }
    return { from: n1, to: n2, error: '' }
  }, [from, to])

  const submit = async () => {
    if (busy || !project || !volume || range.error) return
    setBusy(true)
    setError('')
    try {
      const res = await host.invoke('volume:update', project.path, volume.index, {
        name: name.trim(),
        from: range.from,
        to: range.to,
      })
      if (!res.success) {
        setError(res.error || '没写进卷纲')
        return
      }
      toast.success('这一卷已改')
      await onSaved()
    } finally {
      setBusy(false)
    }
  }

  const preview = volume
    ? `## ${volume.title}${name.trim() ? `《${name.trim()}》` : ''}${range.from !== null && range.to !== null ? `（第${range.from}-${range.to}章）` : ''}`
    : ''

  return (
    <Dialog open={open} onOpenChange={v => { if (!v && !busy) onClose() }}>
      <DialogContent className="max-w-[420px]">
        <DialogHeader>
          <DialogTitle>改这一卷</DialogTitle>
          <DialogDescription>
            只改「小说资料 / 卷纲.md」里这一卷的标题行。这一卷下面的规划正文、以及章节文件都不会动。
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
                placeholder="先不填"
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
                placeholder="先不填"
                onChange={e => setTo(e.target.value)}
              />
            </label>
          </div>
          <p className="st-hint">
            改完的标题：<code className="st-code">{preview}</code>
          </p>
          {(error || range.error) && <p className="st-error">{error || range.error}</p>}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
          <Button onClick={() => void submit()} disabled={busy || !!range.error}>存下</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
