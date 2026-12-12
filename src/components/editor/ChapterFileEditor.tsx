/**
 * ChapterFileEditor — 章节内容/第X章.md 编辑器
 *
 * 页签事实由容器 EditorArea 通过 tab 传入，读/写文件与状态栏回调走 surface；
 * 助手写章落文件后，这里直接可见（前后端同步）。
 *
 * 读/存/防抖/卸载补写/置脏全部下沉到 useDocAutosave。
 *
 * 章节落盘后不再上锁：作者改自己的稿是常态，以前定稿会把文件 chmod 成 0o444，
 * 再让人点「解锁继续修改」——写章工具自己的收尾反而挡住了唯一的合法改稿人。
 * 现在章节和别的文档一样，打开即可编辑、自动保存。
 */
import { useEffect } from 'react'
import type { EditorTab } from '../../stores/editor-store'
import CodeMirrorEditor from './CodeMirrorEditor'
import { useDocAutosave } from './useDocAutosave'
import { chapterCache } from './doc-preload'
import type { EditorSurface } from './editor-surface'

export default function ChapterFileEditor({
  tab,
  surface,
}: {
  tab: EditorTab
  surface: EditorSurface
}) {
  const filePath = tab.filePath || ''
  const { text, setText, saved, error, flush } = useDocAutosave(filePath, chapterCache, tab.id, {
    onEdit: surface.onEdit,
    onWritten: surface.onWritten,
  })

  // 章节内容变了同步进 Tab（字数/预览用），标脏交给 useDocAutosave 内部做；
  // 这一路是重新读盘/外部回填，只换内容、不动 dirty。
  useEffect(() => {
    if (tab.content !== text) surface.onSyncContent(tab.id, text)
  }, [text, tab, surface])

  // 保存态进状态栏（工具条与底部状态栏共用）。写盘失败要显示成"保存失败"，
  // 不能继续显示"编辑中"——那是两种完全不同的事，前者需要人处理。
  useEffect(() => {
    surface.onSavedChange(error ? 'error' : saved ? 'saved' : 'editing')
  }, [saved, error, surface])

  // 换章时先清光标：不清的话状态栏会显示上一章的行:列（假数字）
  useEffect(() => {
    surface.onResetCaret()
  }, [filePath, surface])

  return (
    <div className="flex h-full min-h-0 flex-col">
      {error && (
        <div
          className="flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] bg-[color-mix(in_srgb,var(--color-danger,#f87171)_10%,transparent)] px-4 py-1.5 text-[12px] text-[var(--color-text-secondary)]"
          role="alert"
        >
          <span>保存失败：{error}</span>
        </div>
      )}
      <div className="min-h-0 flex-1">
        <CodeMirrorEditor
          surface={surface}
          content={text}
          onChange={(v) => setText(v)}
          onSave={() => flush()}
          mode="document"
          placeholder="从第一句开始。"
          reportStatus
        />
      </div>
    </div>
  )
}
