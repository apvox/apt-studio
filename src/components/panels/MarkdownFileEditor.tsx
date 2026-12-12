import { useMemo, useRef, useState } from 'react'
import { useDocAutosave, makeDocCache } from '../editor/useDocAutosave'
import type { EditorSurface } from '../editor/editor-surface'
import { useShortcutStore } from '../../stores/shortcut-store'
import { matchesBinding } from '../../shared/shortcut-map'

/**
 * 可直接改的 Markdown 文件（风格样本、参考文风、拆书报告这类）。
 *
 * 保存/脏标记/切 Tab 补写统一走 `useDocAutosave`：
 *   · 以前这里只有一个「保存」按钮，用户切走 Tab（组件卸载）时未保存内容直接消失；
 *   · Tab 也不会进 editor-store 的 dirty，关窗时的关闭确认与落盘握手都看不见它。
 * 现在打字 800ms 自动落盘，切 Tab / 关窗都会补写，按钮只是「立刻写一次」。
 */
export default function MarkdownFileEditor({
  filePath,
  title,
  tabId,
  surface,
}: {
  filePath: string
  content?: string
  title?: string
  tabId?: string
  surface: EditorSurface
}) {
  const cache = useRef(makeDocCache()).current
  const { text, setText, saved, flush } = useDocAutosave(filePath, cache, tabId, {
    onEdit: surface.onEdit,
    onWritten: surface.onWritten,
  })
  const [err, setErr] = useState('')

  const chars = useMemo(() => (text.match(/[\u4e00-\u9fa5]/g) || []).length, [text])
  const dirty = !saved

  return (
    <div className="h-full flex flex-col">
      <div
        className="flex-shrink-0 flex items-center gap-3 px-4 py-2 ui-caption"
        style={{ borderBottom: '0.5px solid var(--color-border)', color: 'var(--color-text-muted)' }}
      >
        <span className="truncate" title={filePath}>{title || filePath}</span>
        <span className="flex-1" />
        <span className="tabular-nums flex-none">{chars} 字</span>
        {dirty && <span className="flex-none" style={{ color: 'var(--color-warning, #d97706)' }}>未保存</span>}
        <button
          onClick={() => { setErr(''); flush() }}
          disabled={!dirty}
          className="flex-none px-3 py-1 rounded-[var(--dsw-radius-md)] ui-label font-medium disabled:opacity-40"
          style={{ backgroundColor: 'var(--color-accent)', color: 'var(--color-accent-text, #fff)' }}
        >
          保存
        </button>
      </div>
      {err && (
        <p className="flex-shrink-0 px-4 py-1 ui-caption" style={{ color: 'var(--color-error)' }}>{err}</p>
      )}
      {!dirty && text && (
        <p className="flex-shrink-0 px-4 py-1 ui-caption" style={{ color: 'var(--color-success, #16a34a)' }}>
          已保存——下一章写正文时会用新内容
        </p>
      )}
      <textarea
        value={text}
        onChange={(e) => { setErr(''); setText(e.target.value) }}
        onKeyDown={(e) => {
          if (!matchesBinding(e, useShortcutStore.getState().bindings.saveDoc)) return
          e.preventDefault()
          setErr('')
          flush()
        }}
        spellCheck={false}
        className="flex-1 w-full resize-none outline-none px-4 py-3 ui-label"
        style={{
          backgroundColor: 'var(--color-bg)',
          color: 'var(--color-text)',
          lineHeight: 1.9,
          fontFamily: 'inherit',
        }}
        placeholder="这里可以直接写——比如一段你想拿来当语感的真人原文。"
      />
    </div>
  )
}
