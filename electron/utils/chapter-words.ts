/**
 * 章节字数：**一处实现，两处使用**（书架 books:stats / 目录树 chapters:list）。
 *
 * 为什么要带缓存：
 *   这两条通道都要「把每一章读一遍数字数」。60 本 × 600 章 = 3.6 万次读盘，
 *   而只要保存一章，整个书架就会重算一遍 —— 主页越用越慢就是从这来的。
 *   字数只取决于文件内容，内容变没变用 `mtimeMs + size` 判
 *   （比只看 mtime 少一次「同一毫秒内改两次」的漏判）。
 *   没变就直接用缓存里的数字，不读文件；只缓存**字数**，不缓存正文。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { mapLimit } from './async-pool'
import { readSource } from './read-source'

/** 字数口径：去掉所有空白后的字符数（和工具/书架/状态栏同一口径） */
export function countWords(text: string): number {
  return text.replace(/\s/g, '').length
}

export interface ChapterWordStat {
  name: string
  mtimeMs: number
  size: number
  words: number
  /** 读文件出错时带上原因；缺省表示读成功或文件不存在，不把 error 当 missing */
  readError?: string
}

interface Cached {
  mtimeMs: number
  size: number
  words: number
}

const caches = new Map<string, Map<string, Cached>>()
const MAX_BOOKS = 200

function cacheOf(dir: string): Map<string, Cached> {
  let cache = caches.get(dir)
  if (!cache) {
    if (caches.size >= MAX_BOOKS) {
      const oldest = caches.keys().next().value
      if (oldest !== undefined) caches.delete(oldest)
    }
    cache = new Map()
    caches.set(dir, cache)
  }
  return cache
}

/**
 * 给定目录与文件名，返回每个文件的 mtime / size / 字数。
 * 读不到的章节字数按 0 计，不影响其余章节；读出错（非文件缺失）会挂在
 * stat.readError 上，和「本来就是空 / 文件不存在」分开，不再被静默当成 missing。
 */
export async function statAndCountChapters(dir: string, names: readonly string[]): Promise<ChapterWordStat[]> {
  if (names.length === 0) return []
  const cache = cacheOf(dir)
  const stats = await mapLimit(names, 16, async (name) => {
    try {
      return { name, st: await fsp.stat(path.join(dir, name)) }
    } catch {
      return null
    }
  })

  const out: ChapterWordStat[] = []
  const byName = new Map<string, ChapterWordStat>()
  const toRead: Array<{ name: string; mtimeMs: number; size: number }> = []
  for (const item of stats) {
    if (!item) continue
    const { name, st } = item
    const stat: ChapterWordStat = { name, mtimeMs: st.mtimeMs, size: st.size, words: 0 }
    out.push(stat)
    byName.set(name, stat)
    const hit = cache.get(name)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) continue
    toRead.push({ name, mtimeMs: st.mtimeMs, size: st.size })
  }

  if (toRead.length > 0) {
    await mapLimit(toRead, 12, async (entry) => {
      const result = await readSource(path.join(dir, entry.name))
      if (result.status === 'ok') {
        cache.set(entry.name, { mtimeMs: entry.mtimeMs, size: entry.size, words: countWords(result.text) })
      } else if (result.status === 'error') {
        // 读出错和「本来就是空」分开记：字数仍按 0 计，错误挂在 stat 上可查
        const stat = byName.get(entry.name)
        if (stat) stat.readError = result.error
      }
      // missing：文件在 stat 之后消失，不写缓存，下次刷新重试
    })
    // 删掉已经被移除的章节，缓存不会随着书稿改名/删章无限涨
    const alive = new Set(out.map((o) => o.name))
    for (const key of cache.keys()) if (!alive.has(key)) cache.delete(key)
  }

  for (const entry of out) {
    const hit = cache.get(entry.name)
    if (hit) entry.words = hit.words
  }
  return out
}

/**
 * 作废字数缓存。
 * 传 fileName 只清这一章（删单章文件后用，不必整本书下次刷新全量重读）；
 * 不传则清整本书（删书 / 改名后用，避免路径复用拿到旧数字）。
 */
export function forgetChapterWords(dir: string, fileName?: string): void {
  const cache = caches.get(dir)
  if (!cache) return
  if (fileName) cache.delete(fileName)
  else caches.delete(dir)
}

/**
 * 单章字数的三态读取结果（回收站清单这类不走共享缓存的一次性场景用）。
 *
 * 为什么不是「读不到就回 0」：
 *   旧 `countWordsSync` 把文件不存在、被占用、内容损坏、权限不够全折成 0 字，
 *   界面上「本来就空」和「读失败」长得一模一样，出问题无从分辨。这里和
 *   `statAndCountChapters` 用同一套读盘口径，missing / error 分开交给调用方。
 */
export type ChapterWordsRead =
  | { status: 'ok'; words: number }
  | { status: 'missing' }
  | { status: 'error'; error: string }

/**
 * 读一章并数字数，三态返回。
 *
 * 为什么复用 `readSource`，而不是在这里再写一份 readFile + try/catch：
 *   读盘口径（ENOENT 判 missing、其余归 error、错误消息怎么取）只允许有一处说法，
 *   两处各写一份迟早分叉（read-source 头注释里讲过同一个理由）。
 * 为什么是异步而不是旧的同步助手：同步 readFileSync 会卡住主进程事件循环，
 *   回收站清单一次要读几十上百章；这个助手本来就不该进高频路径，顺手把同步口径收掉。
 */
export async function readChapterWords(filePath: string): Promise<ChapterWordsRead> {
  const result = await readSource(filePath)
  if (result.status === 'ok') return { status: 'ok', words: countWords(result.text) }
  if (result.status === 'missing') return { status: 'missing' }
  return { status: 'error', error: result.error }
}
