/**
 * 文档预读与缓存槽（轻量模块，不认识 CodeMirror）。
 *
 * 为什么单独拆出来：`EditorArea` 打开页签时要先 preload 一次文件，避免首帧空白。
 * 这两个 preload 以前和编辑器组件放在同一个文件里——于是 `EditorArea` 静态 import
 * 它们就等于把 CodeMirror 整个内核拉回首屏，任何 `lazy()` 都无效。
 * 现在缓存与预读留在这里（只依赖 ipc-client），编辑器组件反过来从这里取缓存。
 *
 * 缓存是模块级的：切 tab 重挂不重读，同一份文件只读一次盘。
 */
import { host } from '../../services/ipc-client'
import { BOOK_DOCS, bookDocByFilePath, type BookDocName } from '../../shared/book-docs'
import { makeDocCache, type DocCache } from './useDocAutosave'

/** 章节正文（第X章.md）只有一个槽：同时只可能在看一章 */
export const chapterCache: DocCache = makeDocCache()

/** 小说资料每种文档一个槽：切 tab 重挂不重读，也避免两份文档互相覆盖 */
export const projectDocCaches = Object.fromEntries(
  BOOK_DOCS.map(def => [def.name, makeDocCache()]),
) as Record<BookDocName, DocCache>

/** 预读章节到缓存（EditorArea 打开章节页签时调用） */
export function preloadChapter(filePath: string): void {
  const cur = chapterCache.get()
  if (cur && cur.path === filePath) return
  host.invoke('fs:read-file', filePath)
    .then((r) => { chapterCache.set({ path: filePath, content: (r as { content?: string })?.content || '', ts: Date.now() }) })
    .catch(() => { chapterCache.set({ path: filePath, content: '', ts: Date.now() }) })
}

/** 预读一份小说资料到它自己的缓存槽（EditorArea 打开资料页签时调用） */
export function preloadProjectDoc(filePath: string): void {
  const def = bookDocByFilePath(filePath)
  if (!def) return
  const cache = projectDocCaches[def.name]
  const cur = cache.get()
  if (cur && cur.path === filePath) return
  host.invoke('fs:read-file', filePath)
    .then((r) => { cache.set({ path: filePath, content: (r as { content?: string })?.content || '', ts: Date.now() }) })
    .catch(() => { cache.set({ path: filePath, content: '', ts: Date.now() }) })
}
