import { useState, type ReactNode } from 'react'
import { BookOpen, Check, Download, FileText, Files, Type, X } from 'lucide-react'
import { useProjectStore } from '../../stores/project-store'
import { exportNovel, type ExportFormat, type ExportSection } from '../../services/export-service'
import { host } from '../../services/ipc-client'
import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { cn } from '../../lib/utils'

type ExportDialogProps = Readonly<{
  isOpen: boolean
  onClose: () => void
}>

interface FormatOption {
  value: ExportFormat
  label: string
  desc: string
  icon: ReactNode
}

/** 放在组件外：每次渲染重建一遍没有意义 */
const FORMAT_OPTIONS: FormatOption[] = [
  { value: 'merged-md', label: '合并 Markdown', desc: '全书合成一个 .md（含角色/大纲/世界观）', icon: <FileText size={18} /> },
  { value: 'split-md', label: '分章 Markdown', desc: '每章一个 .md，另附设定与细纲', icon: <Files size={18} /> },
  { value: 'txt', label: '纯文本 TXT', desc: '去掉格式标记的纯文本', icon: <Type size={18} /> },
  { value: 'epub', label: 'EPUB 电子书', desc: '可直接导入阅读器 / iBooks / Kindle', icon: <BookOpen size={18} /> },
]

/**
 * 勾选状态 → 板块集合，映射只写这一处：
 * 章节正文始终带上；大纲/角色一览两项分别对应两个勾选框，缺哪个就不带哪份材料。
 */
function resolveSections(withOutline: boolean, withCharacters: boolean): ExportSection[] {
  const sections: ExportSection[] = ['chapters']
  if (withOutline) sections.push('outline')
  if (withCharacters) sections.push('characters')
  return sections
}

export default function ExportDialog({ isOpen, onClose }: ExportDialogProps) {
  const project = useProjectStore(state => state.currentProject)
  const [format, setFormat] = useState<ExportFormat>('merged-md')
  const [withOutline, setWithOutline] = useState(true)
  const [withCharacters, setWithCharacters] = useState(true)
  /* 作者名只进 EPUB 的 dc:creator 与封面署名。书库里没有作者字段（一本书可能换笔名），
     所以按机器记一个默认值，导出前还能改。 */
  const [author, setAuthor] = useState(() => {
    try { return localStorage.getItem('wuqiao-export-author') || '' } catch { return '' }
  })
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ success: boolean; path?: string; error?: string } | null>(null)

  const runExport = async () => {
    if (!project) return
    const dir = await host.invoke('dialog:select-folder')
    if (!dir) return
    setBusy(true)
    setResult(null)
    try {
      const sections = resolveSections(withOutline, withCharacters)
      const trimmedAuthor = author.trim()
      try { localStorage.setItem('wuqiao-export-author', trimmedAuthor) } catch { /* 隐私模式忽略 */ }
      setResult(await exportNovel({ target: format, dest: dir, sections, author: trimmedAuthor }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-w-[480px]">
        <DialogHeader>
          <DialogTitleRow />
          <DialogDescription>按磁盘上的章节正文导出，可选带上大纲与角色卡</DialogDescription>
        </DialogHeader>

        <div className="space-y-3 px-5 py-4">
          <div className="space-y-2">
            {FORMAT_OPTIONS.map(option => {
              const active = format === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setFormat(option.value)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-lg border p-3 text-left transition-colors',
                    active
                      ? 'border-[var(--color-accent)] bg-[var(--color-active)]'
                      : 'border-[var(--color-border)] bg-[var(--color-panel)] hover:bg-[var(--color-hover)]'
                  )}
                >
                  <span className={active ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-secondary)]'}>
                    {option.icon}
                  </span>
                  <span>
                    <span className="ui-label block font-medium text-[var(--color-text)]">{option.label}</span>
                    <span className="ui-label block text-[var(--color-text-muted)]">{option.desc}</span>
                  </span>
                </button>
              )
            })}
          </div>

          <div className="space-y-2">
            <label className="ui-label flex cursor-pointer items-center gap-2 text-[var(--color-text-secondary)]">
              <input type="checkbox" checked={withOutline} onChange={event => setWithOutline(event.target.checked)} />
              包含故事大纲与细纲
            </label>
            <label className="ui-label flex cursor-pointer items-center gap-2 text-[var(--color-text-secondary)]">
              <input type="checkbox" checked={withCharacters} onChange={event => setWithCharacters(event.target.checked)} />
              包含角色卡一览
            </label>
          </div>

          {format === 'epub' && (
            <label className="ui-label block space-y-1 text-[var(--color-text-secondary)]">
              <span>作者 / 笔名（写进电子书，可留空）</span>
              <input
                type="text"
                value={author}
                onChange={event => setAuthor(event.target.value)}
                placeholder="例如：穗穗"
                className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-panel)] px-3 py-2 text-[var(--color-text)] outline-none focus:border-[var(--color-accent)]"
              />
            </label>
          )}

          {result && <ResultBanner result={result} />}
        </div>

        <ExportFooter busy={busy} disabled={!project} onExport={runExport} />
      </DialogContent>
    </Dialog>
  )
}

/** 标题行：图标与标题文字收在一起，弹窗壳不关心标题长什么样 */
function DialogTitleRow() {
  return (
    <DialogTitle className="flex items-center gap-2">
      <Download size={16} className="text-[var(--color-accent)]" />
      导出项目
    </DialogTitle>
  )
}

/** 结果条：成功给路径，失败给原因，两种状态共用同一个圆角底色块 */
function ResultBanner({ result }: { result: { success: boolean; path?: string; error?: string } }) {
  return (
    <div
      className={cn(
        'ui-label rounded-lg p-3',
        result.success ? 'bg-green-500/10 text-green-500' : 'bg-red-500/10 text-red-500'
      )}
    >
      {result.success ? (
        <>
          <Check size={12} strokeWidth={1.5} className="mr-1 inline" />
          已导出到: {result.path}
        </>
      ) : (
        <>
          <X size={12} strokeWidth={1.5} className="mr-1 inline" />
          {result.error}
        </>
      )}
    </div>
  )
}

/** 底部动作条：导出按钮的忙态与禁用条件收在这一层 */
function ExportFooter({ busy, disabled, onExport }: { busy: boolean; disabled: boolean; onExport: () => void }) {
  return (
    <DialogFooter className="justify-end">
      <Button variant="outline" onClick={onExport} disabled={busy || disabled}>
        <Download size={13} />
        {busy ? '导出中…' : '选择目录并导出'}
      </Button>
    </DialogFooter>
  )
}
