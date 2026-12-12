/**
 * 章节标题缓存 — 共享工具
 *
 * 供 ManuscriptGroup 和 sync-from-txt 共同使用，
 * 避免服务层直接依赖 UI 组件层造成循环引用。
 */

/** 章节标题内存缓存：path → 显示名 */
export const chapterTitleCache = new Map<string, string>()

/** 清除特定文件的章节标题缓存 */
export function clearChapterTitleCache(filePath?: string) {
  if (filePath) {
    chapterTitleCache.delete(filePath)
  } else {
    chapterTitleCache.clear()
  }
}
