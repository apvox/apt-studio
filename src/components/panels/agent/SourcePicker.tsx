/** 书源库选择面板：拆书 / 扫榜共用。素材在书库根的 `书源/`，点一下就能选。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, FilePlus2, FolderOpen, Loader2, Search, TrendingUp } from 'lucide-react'
import { host } from '../../../services/ipc-client'
import { toast } from '../../ui/feedback'

type Kind = 'book' | 'rank'

interface SourceFile {
  name: string
  path: string
  size: number
  chars: number
  mtime: number
}

interface Props {
  kind: Kind
  onClose: () => void
  onPick: (file: { name: string; path: string }) => void
}

/** 一万字一档：作者关心的是"够不够拆"，不是精确到个位 */
function charsLabel(chars: number, size: number): string {
  if (chars > 0) return chars >= 10000 ? `${(chars / 10000).toFixed(1)} 万字` : `${chars} 字`
  return `${Math.max(1, Math.round(size / 1024))} KB`
}

function timeLabel(ms: number): string {
  const diff = Date.now() - ms
  const day = 24 * 60 * 60 * 1000
  if (diff < 60 * 60 * 1000) return '刚刚'
  if (diff < day) return `${Math.floor(diff / 3600000)} 小时前`
  if (diff < day * 30) return `${Math.floor(diff / day)} 天前`
  return new Date(ms).toLocaleDateString('zh-CN')
}

export default function SourcePicker({ kind, onClose, onPick }: Props) {
  const [files, setFiles] = useState<SourceFile[]>([])
  const [dir, setDir] = useState('')
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  /* 扫榜专用：没有现成榜单文件时，就地粘一段，存成当天的榜单文件 */
  const [pasteMode, setPasteMode] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const pasteRef = useRef<HTMLTextAreaElement | null>(null)

  const title = kind === 'book' ? '选一本参考书来拆' : '选一份榜单来分析'
  const dirHint = kind === 'book' ? '书源/参考书' : '书源/榜单'

  const load = useCallback(async () => {
    setLoading(true)
    const r = await host.invoke('source:list', kind)
    if (r?.error) toast.info('读书源目录失败：' + r.error)
    setDir(r?.dir || '')
    setFiles(r?.files || [])
    setLoading(false)
  }, [kind])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => { if (pasteMode) pasteRef.current?.focus() }, [pasteMode])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return files
    return files.filter(f => f.name.toLowerCase().includes(q))
  }, [files, query])

  const addLocal = useCallback(async () => {
    const picked = await host.invoke('dialog:open-file', {
      filters: [
        { name: kind === 'book' ? '参考书（txt / md）' : '榜单（txt / md）', extensions: ['txt', 'md'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    })
    const paths = (Array.isArray(picked) ? picked : picked ? [picked] : []) as string[]
    if (paths.length === 0) return
    setBusy(true)
    const r = await host.invoke('source:import', kind, paths)
    setBusy(false)
    if (r?.error) { toast.info('导入失败：' + r.error); return }
    if (r?.added) toast.info(`已加入 ${r.added} 个文件${r.skipped ? `（${r.skipped} 个跳过）` : ''}`)
    else toast.info('没有可加入的文件（只收 txt / md）')
    await load()
  }, [kind, load])

  const savePaste = useCallback(async () => {
    const text = pasteText.trim()
    if (!text) { toast.info('先把榜单粘进来'); return }
    if (!dir) { toast.info('书源目录还没就绪，稍后再试'); return }
    const d = new Date()
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const name = `榜单-${stamp}.md`
    setBusy(true)
    const r = await host.invoke('fs:write-file', `${dir}/${name}`, text)
    setBusy(false)
    if (!r?.success) { toast.info('保存失败：' + (r?.error || '未知原因')); return }
    onPick({ name, path: `${dir}/${name}` })
  }, [pasteText, dir, onPick])

  return (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center"
      style={{ backgroundColor: 'rgba(0,0,0,0.3)' }}
      onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        className="rounded-2xl overflow-hidden flex flex-col"
        style={{
          width: 440,
          maxWidth: 'calc(100vw - 40px)',
          maxHeight: 'min(72vh, 560px)',
          backgroundColor: 'var(--color-panel, var(--color-sidebar))',
          border: '1px solid var(--color-border)',
          boxShadow: '0 24px 60px -16px rgba(0,0,0,0.5)',
        }}
      >
        <div className="px-4 pt-3.5 pb-2 flex-shrink-0">
          <div className="flex items-center gap-2">
            <span style={{ color: 'var(--color-text-muted)', display: 'flex' }}>
              {kind === 'book' ? <BookOpen size={14} /> : <TrendingUp size={14} />}
            </span>
            <span className="ui-body font-medium" style={{ color: 'var(--color-text)' }}>{title}</span>
          </div>
          <div className="ui-caption mt-1" style={{ color: 'var(--color-text-muted)', lineHeight: 1.6 }}>
            {kind === 'book'
              ? '从书源库挑一本下载好的书；一次只拆一本。'
              : '从书源库挑一份榜单快照；没有就粘一段新的。'}
          </div>
        </div>

        {files.length > 8 && (
          <div className="px-4 pb-1.5 flex-shrink-0">
            <div className="flex items-center gap-1.5 rounded-lg px-2" style={{ height: 28, border: '1px solid var(--color-border)' }}>
              <Search size={12} style={{ color: 'var(--color-text-muted)' }} />
              <input
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="搜书名"
                className="ui-caption flex-1 bg-transparent outline-none"
                style={{ color: 'var(--color-text)' }}
              />
            </div>
          </div>
        )}

        <div className="px-2 overflow-y-auto flex-1" style={{ minHeight: 120 }}>
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 ui-caption" style={{ color: 'var(--color-text-muted)' }}>
              <Loader2 size={13} className="animate-spin" /> 正在读书源库
            </div>
          ) : pasteMode ? (
            <div className="px-2 py-1">
              <textarea
                ref={pasteRef}
                value={pasteText}
                onChange={e => setPasteText(e.target.value)}
                spellCheck={false}
                placeholder={'书名｜标签｜简介\n（整段粘，格式不用整理）'}
                className="ui-body w-full rounded-xl px-3 py-2.5 outline-none resize-none"
                style={{ height: 190, backgroundColor: 'var(--color-input-bg, rgba(128,128,128,0.08))', border: '1px solid var(--color-border)', color: 'var(--color-text)', lineHeight: 1.65 }}
              />
              <div className="ui-caption mt-1" style={{ color: 'var(--color-text-muted)' }}>
                {pasteText.trim().length} 字 · 存成 榜单-日期.md，下次还能拿来对比
              </div>
            </div>
          ) : shown.length === 0 ? (
            <div className="px-3 py-8 text-center">
              <div className="ui-caption" style={{ color: 'var(--color-text-secondary)', lineHeight: 1.7 }}>
                {files.length === 0
                  ? `${dirHint} 还是空的。`
                  : '没有匹配的书名。'}
              </div>
              <div className="ui-caption mt-1.5" style={{ color: 'var(--color-text-muted)', lineHeight: 1.7 }}>
                {files.length === 0
                  ? (kind === 'book' ? '把下载好的整本 txt 放进去，或点下面「添加本地书」。' : '点下面「添加本地文件」选榜单 txt，或「粘贴榜单」。')
                  : ''}
              </div>
            </div>
          ) : (
            shown.map(f => (
              <button
                key={f.path}
                onClick={() => onPick({ name: f.name, path: f.path })}
                className="w-full text-left rounded-lg px-2.5 py-2 transition-colors"
                style={{ display: 'block' }}
                onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-hover)')}
                onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
              >
                <span className="ui-body block truncate" style={{ color: 'var(--color-text)' }}>
                  {f.name.replace(/\.(txt|md)$/i, '')}
                </span>
                <span className="ui-caption mt-0.5 block" style={{ color: 'var(--color-text-muted)' }}>
                  {charsLabel(f.chars, f.size)} · {timeLabel(f.mtime)}
                </span>
              </button>
            ))
          )}
        </div>

        {!pasteMode && (
          <div
            className="flex items-center gap-2 px-3 py-2 flex-shrink-0"
            style={{ borderTop: '1px solid var(--color-border)' }}
          >
            <button
              onClick={() => void host.invoke('source:reveal', kind)}
              className="ui-caption flex items-center gap-1"
              style={{ color: 'var(--color-text-muted)' }}
              title={dir}
            >
              <FolderOpen size={12} /> 打开目录
            </button>
            <span className="flex-1" />
            <button
              onClick={() => void addLocal()}
              disabled={busy}
              className="ui-caption flex items-center gap-1 rounded-lg px-2"
              style={{ height: 28, border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)' }}
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : <FilePlus2 size={12} />}
              {kind === 'book' ? '添加本地书' : '添加本地文件'}
            </button>
            {kind === 'rank' && (
              <button
                onClick={() => setPasteMode(true)}
                className="ui-caption rounded-lg px-2"
                style={{ height: 28, border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)' }}
              >
                粘贴榜单
              </button>
            )}
          </div>
        )}

        {pasteMode && (
          <div className="flex items-center justify-end gap-2 px-3 py-2 flex-shrink-0" style={{ borderTop: '1px solid var(--color-border)' }}>
            <button
              onClick={() => { setPasteMode(false); setPasteText('') }}
              className="ui-caption rounded-lg px-3"
              style={{ height: 28, border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)' }}
            >返回列表</button>
            <button
              onClick={() => void savePaste()}
              disabled={busy}
              className="ui-caption rounded-lg px-3 font-medium"
              style={{ height: 28, backgroundColor: 'var(--color-accent)', color: '#fff' }}
            >保存并分析</button>
          </div>
        )}
      </div>
    </div>
  )
}
