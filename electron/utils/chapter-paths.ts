/**
 * 章节目录解析 + 章节文件挑选 —— 主进程侧的唯一入口。
 * 规则本体在 `src/shared/chapter-files.ts`（主进程 / 渲染进程共用），这里只负责碰磁盘。
 */
import fs from 'node:fs'
import path from 'node:path'
import { chapterNumberOf, pickChapterFiles, type ChapterFilePick } from '../../src/shared/chapter-files'

/**
 * 章节目录：有 `章节内容/` 就用它；没有但根目录直接躺着章节（早期结构），用根目录。
 * 与 novel-core 的 `chapterDir()` 逐字一致 —— 两套判据分叉就会出现
 *   「界面看得见、AI 读不到」或反过来。
 */
export function chapterBaseDir(bookDir: string): string {
  const std = path.join(bookDir, '章节内容')
  if (fs.existsSync(std)) return std
  try {
    const legacy = fs.readdirSync(bookDir).some((f) => chapterNumberOf(f) !== null)
    if (legacy) return bookDir
  } catch { /* 读不到就当标准结构 */ }
  return std
}

/** 目录里的全部章节文件名（含变体），不做挑选 */
export function listChapterFileNames(baseDir: string): string[] {
  try {
    return fs.readdirSync(baseDir).filter((f) => chapterNumberOf(f) !== null)
  } catch {
    return []
  }
}

/** 书目录 → 每章选一个文件（口径见 shared/chapter-files） */
export function listChapterPicks(bookDir: string): { baseDir: string; picks: ChapterFilePick[] } {
  const baseDir = chapterBaseDir(bookDir)
  return { baseDir, picks: pickChapterFiles(listChapterFileNames(baseDir)) }
}

/**
 * 这个文件是不是本章**被选中**的那一份？
 *
 * 用在知识库自动入库：同一章可能有 `第3章.md` 和 `第3章_另一版.md`，
 * 两份都入库就是"搜一次返回两章同一段剧情"，注入上下文时还把前文挤掉。
 * 判据必须是 pickChapterFiles（界面、工具、知识库共用同一套），
 * 不能再用 `/^第\d+章\.md$/` 这种只认正式版的正则——那样 `第十二章.md`（中文数字）
 * 和带标题的 `第3章 开端.md` 都进不了库，作者搜不到自己刚写的章。
 */
export function isChosenChapterFile(baseDir: string, fileName: string): boolean {
  const n = chapterNumberOf(fileName)
  if (n === null) return false
  const pick = pickChapterFiles(listChapterFileNames(baseDir)).find((p) => p.n === n)
  return pick?.file === fileName
}
