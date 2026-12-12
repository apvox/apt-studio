/**
 * 书源库：拆书 / 扫榜的素材来源。
 * 目录是书库的**兄弟目录**（`<书库根>/../书源/`）——放进书库根会被 `books:list` 当成一本假书。
 * 只做三件事：列（带字数）、导入（复制不搬）、打开目录。不抓站、不清洗内容。
 */
import { shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { getBooksRoot } from '../utils/config-utils'
import type { HandlerTable } from '../ipc/route'

export type SourceKind = 'book' | 'rank'

/** 书源目录：<书库根>/../书源/{参考书|榜单}（书库的兄弟目录，避免书架多出一本假书） */
export function sourceDir(kind: SourceKind): string {
  return path.join(path.dirname(getBooksRoot()), '书源', kind === 'book' ? '参考书' : '榜单')
}

const TEXT_EXT = new Set(['.txt', '.md'])
const MAX_COUNT_BYTES = 40 * 1024 * 1024 // 40MB 以上的先不算字数（读一遍太慢）

/**
 * 数汉字：优先 UTF-8；出现替换字符（\uFFFD）说明是 GBK，回退 GBK 解一次。
 * 只数汉字，不含标点/空白——和工具里 `checkStyle` 的口径一致。
 */
function countChinese(buf: Buffer): number {
  let text = buf.toString('utf8')
  if (text.includes('\uFFFD')) {
    try { text = new TextDecoder('gbk').decode(buf) } catch { /* 解不了就用 utf8 的结果 */ }
  }
  const m = text.match(/[\u4e00-\u9fa5]/g)
  return m ? m.length : 0
}

interface SourceFile {
  name: string
  path: string
  size: number
  chars: number
  mtime: number
}

function listFiles(dir: string): SourceFile[] {
  let names: string[] = []
  try { names = fs.readdirSync(dir) } catch { return [] }
  const out: SourceFile[] = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    /* 目录里放的说明文件不是书源：`说明.txt` / `README.md` 不该出现在可选列表里 */
    if (/^(说明|书源说明|readme)/i.test(name)) continue
    if (!TEXT_EXT.has(path.extname(name).toLowerCase())) continue
    const p = path.join(dir, name)
    try {
      const st = fs.statSync(p)
      if (!st.isFile()) continue
      let chars = 0
      if (st.size <= MAX_COUNT_BYTES) {
        try { chars = countChinese(fs.readFileSync(p)) } catch { /* 读不了就报 0 字 */ }
      }
      out.push({ name, path: p, size: st.size, chars, mtime: st.mtimeMs })
    } catch { /* 单个文件坏掉不影响整张列表 */ }
  }
  // 新的在前：最近下载/更新的那本通常就是想拆的那本
  return out.sort((a, b) => b.mtime - a.mtime)
}

/** 同名不覆盖：`书名.txt` → `书名 (2).txt` */
function uniqueDest(dir: string, name: string): string {
  const base = path.basename(name, path.extname(name))
  const ext = path.extname(name)
  let candidate = path.join(dir, name)
  let i = 2
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${i})${ext}`)
    i++
  }
  return candidate
}

export const sourceRoutes: HandlerTable = {
  'source:list': async ([kind]) => {
    const dir = sourceDir(kind)
    try {
      fs.mkdirSync(dir, { recursive: true })
      return { dir, files: listFiles(dir) }
    } catch (e) {
      return { dir, files: [], error: e instanceof Error ? e.message : String(e) }
    }
  },

  'source:import': async ([kind, paths]) => {
    const dir = sourceDir(kind)
    let added = 0
    let skipped = 0
    try {
      fs.mkdirSync(dir, { recursive: true })
      for (const p of paths || []) {
        if (!TEXT_EXT.has(path.extname(p).toLowerCase())) { skipped++; continue }
        if (!fs.existsSync(p)) { skipped++; continue }
        // 已经在库里（同目录、同大小）就不重复拷一份
        const dest = uniqueDest(dir, path.basename(p))
        fs.copyFileSync(p, dest)
        added++
      }
      return { added, skipped, dir }
    } catch (e) {
      return { added, skipped, dir, error: e instanceof Error ? e.message : String(e) }
    }
  },

  'source:reveal': async ([kind]) => {
    const dir = sourceDir(kind)
    try {
      fs.mkdirSync(dir, { recursive: true })
      await shell.openPath(dir)
      return { success: true, dir }
    } catch (e) {
      return { success: false, dir, error: e instanceof Error ? e.message : String(e) }
    }
  },
}
