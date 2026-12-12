/**
 * chapter-tabs — 章节 tab 的 id 约定与「打开某一章」（唯一实现）。
 *
 * 为什么从 ManuscriptPane 里搬出来：这份约定现在有四个调用方 ——
 *   目录树（点章）、新建章节之后（跳过去）、删除章节之后（关掉 tab）、
 *   以及「打开一本书时接着上次那一章」（useManuscriptSync）。
 * 留在组件的文件里会让 hooks 反向依赖组件模块；tab id 拼法一旦分叉，
 * 就会出现"同一个文件开成两个 tab / 关了 tab 但编辑器还认它"。
 */

import { useEditorStore } from '../stores/editor-store'

/** 章节 tab 的 id：固定成 `章节内容/第N章.md`。
 *  id 是「第 N 章」这个身份的键，不是磁盘路径——旧书章节可能在书根、也叫
 *  `新书第3章.md`，但同一章在界面上只能有一个 tab。真正的 filePath 由调用方传入。 */
export function chapterTabId(n: number): string {
  return `章节内容/第${n}章.md`
}

/** 打开一章：已在 tab 里就只切过去（openTab 内部按 id 去重）。
 *  filePath 必须用 chapters:list 给的 `chapter.path`：旧书章节不在 章节内容/，
 *  硬拼路径会打开一个不存在的文件（空白编辑器），用户以为稿子丢了。 */
export function openChapterTab(projectPath: string, n: number, filePath?: string): void {
  const base = projectPath.replace(/\\/g, '/')
  useEditorStore.getState().openTab({
    id: chapterTabId(n),
    name: `第 ${n} 章`,
    type: 'chapter',
    filePath: filePath || `${base}/章节内容/第${n}章.md`,
  } as never)
}
