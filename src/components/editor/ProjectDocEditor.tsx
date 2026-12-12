/**
 * ProjectDocEditor — 小说资料下的 Markdown 文档编辑器合并，收口）
 *
 * 以前世界观 / 人物库 / 章节摘要各有一份 40 行完全相同的实现，只有文件名不同；
 * 卷纲更特殊：被当成只读 `arch-file`，还额外加了一道「没写就不让打开」的判断。
 * 结果同一个「小说资料」组里，四个文件三种行为，改一处要挨个改三份。
 *
 * 现在只有这一份实现，文档清单来自 `shared/book-docs.ts` 那张表：
 * 读文件、800ms 防抖、切 tab 补写、助手写盘后刷新——所有文档行为完全一致，
 * 加一份新资料只改表，不动这里。没写过的文件不会被拦：读到空串就是空文档，
 * 作家直接写，首次输入后自动落盘。
 */
import { useEffect } from 'react'
import { bookDocPath, type BookDocName } from '../../shared/book-docs'
import CodeMirrorEditor from './CodeMirrorEditor'
import { useDocAutosave } from './useDocAutosave'
import { projectDocCaches } from './doc-preload'
import type { EditorSurface } from './editor-surface'

/** 兼容旧调用点：文档名就是那张表里的名字 */
export type ProjectDocName = BookDocName

export default function ProjectDocEditor({
  doc, tabId, projectPath, surface,
}: {
  doc: BookDocName
  tabId?: string
  projectPath: string
  surface: EditorSurface
}) {
  const filePath = projectPath ? bookDocPath(projectPath, doc) : ''
  const { text, setText, saved, error, flush } = useDocAutosave(filePath, projectDocCaches[doc], tabId, {
    onEdit: surface.onEdit,
    onWritten: surface.onWritten,
  })

  /* 细纲就是一个完整文件：打开从文首读起，和世界观 / 人物库完全一致，
     不再有「跳到第 N 章」这类隐藏的打开参数。 */

  // V62：自己那条「世界观.md 已保存」信息栏删了——编辑区顶部有统一工具条，
  //   保存态进 editor-status-store，由工具条和底部状态栏读（字数同理）。
  useEffect(() => {
    surface.onSavedChange(error ? 'error' : saved ? 'saved' : 'editing')
  }, [saved, error, surface])
  useEffect(() => {
    surface.onResetCaret()
  }, [doc, surface])

  return (
    <div className="h-full">
      <CodeMirrorEditor
        surface={surface}
        content={text}
        onChange={(v) => setText(v)}
        onSave={() => flush()}
        mode="document"
        placeholder=""
        reportStatus
      />
    </div>
  )
}
