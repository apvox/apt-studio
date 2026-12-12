/**
 * 章节账本销账 —— 主进程侧的唯一入口。
 *
 * 为什么要有这一层：删章的入口有两个，一个在界面（`chapter:delete`），一个在助手工具
 * （`novel_write_chapter` 重写旧章前先撤旧账）。两边各写一份"怎么销账"的话，
 * 判据只要分叉一次——比如一边认 `## 第N章`、另一边只认 `###`——摘要里就会出现同一章的两块，
 * 或者时间线删不干净。所以主进程这边不复刻逻辑，直接 require 工具层那一份
 * （`engine-tools/novel-core.js`），跟 AI 走的是同一段代码。
 *
 * 为什么用 `createRequire` 而不是 `import`：
 *   novel-core 是 CJS、体积 280KB+，并且带着它自己的 fs 写盘习惯（备份 + 原子写）。
 *   走 require 拿到的是工具运行时真正在用的那一份产物；改成 import 就得让打包器
 *   再处理一遍 CJS 依赖，等于为同一份代码维护两种加载方式。
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { factoryTemplateDir } from '../paths'

/** novel-core 里我们用到的那几个函数（其余不展开，避免把整份 CJS 的类型带进来） */
interface LedgerModule {
  retractChapterState?: (dir: string, chapterNumber: number) => number
  clearWorldSection?: (chapter: number, dir?: string) => number
  moveChapterToTrash?: (dir: string, fileName: string, title?: string) => { trashRel?: string }
  listChapterTrash?: (dir: string) => ChapterTrashEntry[]
  restoreChapterFromTrash?: (dir: string, trashName: string) => ChapterTrashRestore
  deleteChapterTrashItem?: (dir: string, trashName: string) => { ok: boolean; error?: string }
  emptyChapterTrash?: (dir: string, retentionDays?: number) => { removed: number; kept: number }
  pruneChapterTrash?: (dir: string, retentionDays?: number) => { removed: number; kept: number }
}

/** 回收站里的一章（字段都由工具层给出，界面不重新拼） */
export interface ChapterTrashEntry {
  /** 回收站里的实际文件名（带时间戳前缀），恢复 / 删除都按它定位 */
  trashName: string
  /** 删之前的章节文件名，如 `第3章.md` */
  originalFile: string
  /** 删之前的章名（可能为空） */
  title: string
  /** ISO 时间 */
  deletedAt: string
  size: number
  chapterNumber: number | null
}

export interface ChapterTrashRestore {
  ok: boolean
  error?: string
  originalFile?: string
  restoredAs?: string
  renamed?: boolean
  /** 原章号已被占用，恢复稿排到了末尾新章号 */
  renumbered?: boolean
  title?: string
}

export interface LedgerRetractResult {
  /** 销掉的时间线条目 + 摘要节数 */
  entries: number
  /** 世界观里销掉的小节数（0 或 1） */
  world: number
  /** 销账过程中的失败原因；有它意味着账没销干净，调用方必须如实告诉用户 */
  error?: string
}

const requireFromHere = createRequire(__filename)

let cached: { file: string; mod: LedgerModule } | null = null

function loadLedger(): LedgerModule {
  const file = path.join(factoryTemplateDir(), 'engine-tools', 'novel-core.js')
  if (cached && cached.file === file) return cached.mod
  const mod = requireFromHere(file) as LedgerModule
  cached = { file, mod }
  return mod
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 把某一章从账本里撤掉：时间线里 `chapter === n` 的行、摘要里该章那一节、世界观里该章那一节。
 *
 * 不抛异常：删章已经成功了，账没销干净属于"部分完成"，要能把原因带回界面提示，
 * 而不是让整个删除动作看起来失败（正文确实已经没了）。
 *
 * @param bookDir 书目录（含 `小说资料/`）
 * @param chapterNumber 章号
 */
export function retractChapterLedger(bookDir: string, chapterNumber: number): LedgerRetractResult {
  const result: LedgerRetractResult = { entries: 0, world: 0 }
  const n = Number(chapterNumber)
  if (!Number.isInteger(n) || n < 1) return { ...result, error: `章号不合法：${chapterNumber}` }

  let mod: LedgerModule
  try {
    mod = loadLedger()
  } catch (e) {
    return { ...result, error: `账本模块加载失败（${message(e)}）` }
  }

  const errors: string[] = []
  if (typeof mod.retractChapterState !== 'function') {
    errors.push('novel-core 里没有 retractChapterState（引擎工具产物是旧版，跑一次 npm run build:engine-tools）')
  } else {
    try {
      result.entries = Number(mod.retractChapterState(bookDir, n)) || 0
    } catch (e) {
      errors.push(`时间线/摘要销账失败（${message(e)}）`)
    }
  }
  if (typeof mod.clearWorldSection !== 'function') {
    errors.push('novel-core 里没有 clearWorldSection（引擎工具产物是旧版，跑一次 npm run build:engine-tools）')
  } else {
    try {
      result.world = Number(mod.clearWorldSection(n, bookDir)) || 0
    } catch (e) {
      errors.push(`世界观销账失败（${message(e)}）`)
    }
  }

  return errors.length > 0 ? { ...result, error: errors.join('；') } : result
}

/**
 * 把章文件移进本书的回收站（`.wuqiao-trash/chapters/`）。
 *
 * 界面删章以前走 `fs.rmSync`，和助手工具（`novel_delete_chapter` → 同一个
 * `moveChapterToTrash`）两条命运：AI 删的可恢复，人点的直接销毁。
 * 同一动作必须同一个实现，否则「删错了还能捞回来」只对一半入口成立。
 *
 * 失败即抛：调用方必须知道文件没动，而不是静默当成删掉了。
 */
export function moveChapterToTrashFile(bookDir: string, fileName: string, title = ''): { trashRel: string } {
  const mod = loadLedger()
  if (typeof mod.moveChapterToTrash !== 'function') {
    throw new Error('novel-core 里没有 moveChapterToTrash（引擎工具产物是旧版，跑一次 npm run build:engine-tools）')
  }
  const moved = mod.moveChapterToTrash(bookDir, fileName, title)
  return { trashRel: moved?.trashRel ?? '' }
}

/** 回收站面板：列出现有文件（新 → 旧）。目录不存在返回空数组，不算错误 */
export function listChapterTrashFiles(bookDir: string): ChapterTrashEntry[] {
  const mod = loadLedger()
  if (typeof mod.listChapterTrash !== 'function') {
    throw new Error('novel-core 里没有 listChapterTrash（引擎工具产物是旧版，跑一次 npm run build:engine-tools）')
  }
  const rows = mod.listChapterTrash(bookDir)
  return Array.isArray(rows) ? rows : []
}

/** 恢复一章。失败不抛，把原因回给界面（可能只是重名、文件已被别处清掉） */
export function restoreChapterTrashFile(bookDir: string, trashName: string): ChapterTrashRestore {
  const mod = loadLedger()
  if (typeof mod.restoreChapterFromTrash !== 'function') {
    throw new Error('novel-core 里没有 restoreChapterFromTrash（引擎工具产物是旧版，跑一次 npm run build:engine-tools）')
  }
  return mod.restoreChapterFromTrash(bookDir, trashName)
}

/** 永久删掉回收站里的一项 */
export function removeChapterTrashFile(bookDir: string, trashName: string): { ok: boolean; error?: string } {
  const mod = loadLedger()
  if (typeof mod.deleteChapterTrashItem !== 'function') {
    throw new Error('novel-core 里没有 deleteChapterTrashItem（引擎工具产物是旧版，跑一次 npm run build:engine-tools）')
  }
  return mod.deleteChapterTrashItem(bookDir, trashName)
}

/** 清空回收站；retentionDays > 0 时只清早于 N 天前的 */
export function emptyChapterTrashDir(bookDir: string, retentionDays = 0): { removed: number; kept: number } {
  const mod = loadLedger()
  if (typeof mod.emptyChapterTrash !== 'function') {
    throw new Error('novel-core 里没有 emptyChapterTrash（引擎工具产物是旧版，跑一次 npm run build:engine-tools）')
  }
  return mod.emptyChapterTrash(bookDir, retentionDays)
}

/** 按保留天数自动清理；0 = 不自动清理（永不删） */
export function pruneChapterTrashDir(bookDir: string, retentionDays: number): { removed: number; kept: number } {
  const mod = loadLedger()
  if (typeof mod.pruneChapterTrash !== 'function') {
    throw new Error('novel-core 里没有 pruneChapterTrash（引擎工具产物是旧版，跑一次 npm run build:engine-tools）')
  }
  return mod.pruneChapterTrash(bookDir, retentionDays)
}
