import { useCallback, useMemo, useState } from 'react'
import { AlertTriangle, BookOpen, Clock, FileUp, FolderOpen, Zap } from 'lucide-react'
import { useProjectStore } from '../../stores/project-store'
import { host } from '../../services/ipc-client'
import { estimateImportCost, importNovelToProject, type ImportedChapter } from '../../services/import-novel'
import { Dialog, DialogContent, DialogHeader, DialogFooter, DialogTitle, DialogDescription } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { Label } from '../ui/Label'

interface Props {
  open: boolean
  onClose: () => void
}

/** 拆章阶段：idle 还没选文件 / splitting 正在拆 / ready 有结果 */
type SplitPhase = 'idle' | 'splitting' | 'ready'

/** Windows 与 POSIX 路径都要能取到文件名 */
function baseName(filePath: string): string {
  const file = filePath.split(/[\\/]/).pop() ?? ''
  return file.replace(/\.(txt|md|text)$/i, '') || '导入小说'
}

function joinPath(dir: string, name: string): string {
  return `${dir.replace(/[\\/]+$/, '').replace(/\\/g, '/')}/${name}`
}

/** 弹窗标题：图标配书名，单独成块便于头部复用 */
function TitleRow() {
  return (
    <>
      <FileUp size={18} className="text-[var(--color-accent)]" />
      导入已有小说
    </>
  )
}

interface FooterActionsProps {
  importing: boolean
  canConfirm: boolean
  chapterCount: number
  onCancel: () => void
  onConfirm: () => void
}

/** 底部两枚按钮：取消与确认导入，状态由父级算好传下来 */
function FooterActions({ importing, canConfirm, chapterCount, onCancel, onConfirm }: FooterActionsProps) {
  return (
    <>
      <Button variant="ghost" onClick={onCancel}>取消</Button>
      <Button variant="ai" onClick={onConfirm} disabled={!canConfirm}>
        <FileUp size={14} />
        {importing ? '导入中…' : `开始导入（${chapterCount} 章）`}
      </Button>
    </>
  )
}

export default function ImportNovelDialog({ open, onClose }: Props) {
  const buildProject = useProjectStore(state => state.buildProject)

  const [name, setName] = useState('')
  const [savePath, setSavePath] = useState('')
  const [files, setFiles] = useState<string[]>([])
  const [chapters, setChapters] = useState<ImportedChapter[]>([])
  const [totalWords, setTotalWords] = useState(0)
  const [phase, setPhase] = useState<SplitPhase>('idle')
  const [splitError, setSplitError] = useState('')
  const [importing, setImporting] = useState(false)
  const [progress, setProgress] = useState<{ pct: number; msg: string } | null>(null)
  const [importError, setImportError] = useState('')

  const pickFiles = useCallback(async () => {
    const picked = await host.invoke('dialog:select-novel-files')
    if (!picked?.length) return

    setFiles(picked)
    setChapters([])
    setSplitError('')
    if (!name.trim()) setName(baseName(picked[0]))

    setPhase('splitting')
    try {
      const result = await host.invoke('import:split-chapters', picked)
      if (!result.success) {
        setSplitError(result.error || '拆章失败')
        setPhase('idle')
        return
      }
      setChapters(result.chapters)
      setTotalWords(result.totalWords)
      setPhase('ready')
    } catch (error) {
      setSplitError(String(error))
      setPhase('idle')
    }
  }, [name])

  const pickFolder = useCallback(async () => {
    const picked = await host.invoke('dialog:select-folder')
    if (picked) setSavePath(picked)
  }, [])

  /** 3md 体系：建骨架 + 写章节文件，全程不调 LLM */
  const startImport = useCallback(async () => {
    const trimmedName = name.trim()
    const targetDir = savePath.trim()
    if (!trimmedName || !targetDir || chapters.length === 0 || importing) return

    setImporting(true)
    setImportError('')
    setProgress(null)
    try {
      const created = await buildProject({ name: trimmedName, path: targetDir, genre: '', targetAudience: '' })
      if (!created) return

      const projectPath = useProjectStore.getState().currentProject?.path ?? joinPath(targetDir, trimmedName)
      const result = await importNovelToProject(projectPath, chapters, {
        onProgress: (pct, msg) => setProgress({ pct, msg }),
      })
      if (!result.success) {
        setImportError(result.error || '导入失败')
        return
      }
      // 章节落盘后侧边栏由 fs:project-changed 自动重拉，这里不用手动刷新
      onClose()
    } catch (error) {
      console.error('[novel-import] 落盘异常:', error)
      setImportError(String(error))
    } finally {
      setImporting(false)
    }
  }, [name, savePath, chapters, importing, buildProject, onClose])

  const estimate = useMemo(
    () => (phase === 'ready' && chapters.length > 0 ? estimateImportCost(totalWords, chapters.length) : null),
    [phase, chapters.length, totalWords]
  )

  const canImport = !importing && phase === 'ready' && name.trim() !== '' && savePath.trim() !== ''

  return (
    <Dialog open={open} onOpenChange={value => !value && onClose()}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TitleRow />
          </DialogTitle>
          <DialogDescription>选文件后自动拆章，确认章节数与字数再导入</DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-4 overflow-y-auto px-5 py-4">
          <div>
            <Label>小说文件</Label>
            <div className="flex gap-2">
              <div className="ui-label flex min-w-0 flex-1 items-center gap-2 truncate rounded-lg border border-[var(--color-border)] bg-[var(--color-input)] px-3 py-2 text-[var(--color-text-muted)]">
                <BookOpen size={14} className="shrink-0" />
                <span className={files.length > 0 ? 'truncate text-[var(--color-text)]' : 'truncate'}>
                  {files.length > 0 ? `${files.length} 个文件已选` : '支持 .txt / .md，可多选'}
                </span>
              </div>
              <Button variant="outline" onClick={pickFiles} disabled={phase === 'splitting'}>
                <FolderOpen size={14} />
                选择
              </Button>
            </div>
          </div>

          {phase === 'splitting' && (
            <div className="ui-label flex items-center gap-2 rounded-lg bg-[var(--color-hover)] px-3 py-2 text-[var(--color-text-secondary)]">
              <div className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
              正在分析并拆分章节…
            </div>
          )}

          {splitError && (
            <div className="ui-label flex items-center gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-[var(--color-danger,#dc2626)]">
              <AlertTriangle size={14} />
              {splitError}
            </div>
          )}

          {phase === 'ready' && chapters.length > 0 && (
            <div className="overflow-hidden rounded-lg border border-[var(--color-border)]">
              <div className="flex items-center gap-4 bg-[var(--color-hover)] px-3 py-2">
                <span className="ui-label font-medium text-[var(--color-text)]">共 {chapters.length} 章</span>
                <span className="ui-label text-[var(--color-text-muted)]">{totalWords.toLocaleString()} 字</span>
                <span className="ui-label text-[var(--color-text-muted)]">
                  平均 {Math.round(totalWords / chapters.length).toLocaleString()} 字/章
                </span>
              </div>
              <div className="max-h-[160px] space-y-1 overflow-y-auto px-3 py-2">
                {chapters.slice(0, 8).map(chapter => (
                  <div key={chapter.ordinal} className="ui-label flex items-center justify-between">
                    <span className="text-[var(--color-text-secondary)]">
                      第{chapter.ordinal}章 {chapter.title}
                    </span>
                    <span className="text-[var(--color-text-muted)]">
                      {(chapter.chars ?? chapter.body.length).toLocaleString()} 字
                    </span>
                  </div>
                ))}
                {chapters.length > 8 && (
                  <div className="ui-label py-1 text-center text-[var(--color-text-muted)]">
                    ··· 还有 {chapters.length - 8} 章 ···
                  </div>
                )}
              </div>
            </div>
          )}

          <div>
            <Label>作品名称</Label>
            <Input value={name} onChange={event => setName(event.target.value)} />
          </div>

          <div>
            <Label>保存位置</Label>
            <div className="flex gap-2">
              <Input value={savePath} onChange={event => setSavePath(event.target.value)} className="flex-1" />
              <Button variant="outline" onClick={pickFolder}>
                <FolderOpen size={14} />
                选择
              </Button>
            </div>
          </div>

          {estimate && (
            <div className="space-y-1.5 rounded-lg border border-[var(--color-accent)]/15 bg-[var(--color-accent)]/[0.06] px-3 py-2.5">
              <div className="flex items-center gap-1.5">
                <Zap size={13} className="text-[var(--color-accent)]" />
                <span className="ui-label font-medium text-[var(--color-text)]">预估 AI 消耗</span>
              </div>
              <div className="ui-label space-y-0.5 text-[var(--color-text-muted)]">
                {estimate.breakdown.split('\n').map((line, index) => (
                  <div key={index}>{line}</div>
                ))}
              </div>
              <div className="ui-label flex items-center gap-1 text-[var(--color-text-secondary)]">
                <Clock size={11} />约 {estimate.estimatedMinutes} 分钟（随模型速度波动）
              </div>
            </div>
          )}
        </div>

        {progress && (
          <div className="px-5 pb-1">
            <div className="ui-label flex items-center gap-2 text-[var(--color-text-secondary)]">
              <div className="h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent" />
              <span>{progress.msg}</span>
              <span className="ml-auto text-[var(--color-text-muted)]">{progress.pct}%</span>
            </div>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-[var(--color-hover)]">
              <div
                className="h-full rounded-full bg-[var(--color-accent)] transition-all"
                style={{ width: `${progress.pct}%` }}
              />
            </div>
          </div>
        )}

        {importError && (
          <div className="px-5 pb-1">
            <div className="ui-label flex items-center gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-[var(--color-danger,#dc2626)]">
              <AlertTriangle size={14} />
              {importError}
            </div>
          </div>
        )}

        <DialogFooter>
          <FooterActions
            importing={importing}
            canConfirm={canImport}
            chapterCount={chapters.length}
            onCancel={onClose}
            onConfirm={startImport}
          />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
