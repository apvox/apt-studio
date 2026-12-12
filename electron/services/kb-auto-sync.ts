import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { importFolder, importText, listDocuments } from './knowledge-base'
import { compactTables, getStats } from './kb-store'
import { pickChapterFiles } from '../../src/shared/chapter-files'
import { isChosenChapterFile, listChapterFileNames } from '../utils/chapter-paths'

/**
 * 章节文件 → 知识库的自动同步。
 *
 * 两条原则：
 *   1. **用内容指纹判断，不信 mtime**。回滚、拷贝、另存都会改 mtime 而不改内容，
 *      跟着 mtime 走就是「书没改，打开却入库半天」。记录落盘到 `.wuqiao/kb-synced.json`，
 *      重启后不用重算。
 *   2. **入库成功才登记**。先登记后写入的话，一次写库失败就会把章节永久标记成已入，
 *      之后内容再不变也不会重试，表现是「某几章搜不到、重启也没用」。
 *
 * 另外负责「库被隔离/清空后自己补回来」：检索对空表返回 []，不报错，
 * 那是静默的功能退化，比报错更难发现。
 */

interface SyncRecord {
  size: number
  mtimeMs: number
  hash: string
}

const CHAPTER_EXT = /\.(md|txt|markdown)$/i
/**
 * 停手多久才入库。
 *
 * 旧值 800ms 和编辑器的自动保存同频：作者每停 0.8 秒，这里就重读整章、重写入库一次
 * （LanceDB 一次 import 是删旧块 + 插新块 + 落 manifest，还顺带重写 kb-synced.json）。
 * 连续写作时这是**每 1–2 秒一次库写**，纯属拿磁盘寿命换"提前 20 秒能搜到"。
 * 4 秒 + 下面每章 20 秒的冷却，把稳态写入从"每次停顿"降到"每分钟几次"。
 */
const DEBOUNCE_MS = 4000
/** 同一章两次真正入库之间的最小间隔 */
const MIN_INTERVAL_MS = 20_000

const asKey = (target: string) => path.normalize(target).replace(/\\/g, '/').toLowerCase()
const fingerprint = (text: string) => createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 16)

export interface KbAutoSync {
  /** 开始监听某个项目前调用：把持久化记录读回来 */
  attach(projectPath: string): void
  /** 章节文件变动（停手 4s + 每章 20s 冷却后入库；内容没变不写库） */
  schedule(projectPath: string, absPath: string): void
  /** 停止监听某本书：把还没到点的入库定时器全部取消（换书后不该再往旧书写库） */
  detach(projectPath: string): void
  /** 库为空而书里有章节时，自己建一次索引；完成标记落在 .wuqiao/kb-rebuild.done */
  rebuildIfEmpty(projectPath: string): Promise<void>
  /** 每天最多一次：合并 Lance 碎片、清掉 24 小时前的旧版本（控制库目录体积） */
  compactIfStale(projectPath: string): Promise<void>
}

export function createKbAutoSync(): KbAutoSync {
  const synced = new Map<string, SyncRecord>()
  const loadedProjects = new Set<string>()
  const docNames = new Map<string, Set<string>>()
  const timers = new Map<string, NodeJS.Timeout>()
  /** 每章上一次真正走完 syncChapter 的时间，用来做入库冷却 */
  const lastSyncAt = new Map<string, number>()
  /**
   * 正在入库的章节。
   * 同一章两次入库**不能并发**：importText 是"先插新块、再按文件名删旧块"，
   * 两个并发跑到一半就会互相删掉对方刚插的块 —— 最后库里留的是旧内容，
   * 而 kb-synced.json 记的是新哈希（表现为"改了却搜不到，重启也不修"）。
   */
  const inFlight = new Set<string>()
  const rebuilt = new Set<string>()

  const syncedFile = (projectPath: string) => path.join(projectPath, '.wuqiao', 'kb-synced.json')
  const doneMarker = (projectPath: string) => path.join(projectPath, '.wuqiao', 'kb-rebuild.done')

  const loadRecords = (projectPath: string) => {
    const key = asKey(projectPath)
    if (loadedProjects.has(key)) return
    loadedProjects.add(key)

    const file = syncedFile(projectPath)
    try {
      if (!fs.existsSync(file)) return
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, SyncRecord>
      for (const [filePath, record] of Object.entries(parsed)) {
        if (record && typeof record.hash === 'string') synced.set(filePath, record)
      }
    } catch (error) {
      console.warn('[WuQiao KB] 读同步记录失败（按未入过处理）:', error)
    }
  }

  /** 只落这本书自己的记录，并走临时文件 + rename，避免留下半截 JSON */
  const saveRecords = (projectPath: string) => {
    const file = syncedFile(projectPath)
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const prefix = asKey(projectPath)
      const payload: Record<string, SyncRecord> = {}
      for (const [filePath, record] of synced) {
        if (asKey(filePath).startsWith(prefix)) payload[filePath] = record
      }
      const temp = `${file}.tmp`
      fs.writeFileSync(temp, JSON.stringify(payload, null, 2), 'utf-8')
      fs.renameSync(temp, file)
    } catch (error) {
      console.warn('[WuQiao KB] 写同步记录失败（不影响入库）:', error)
    }
  }

  /** 库里已有的文件名：每项目只查一次（150 章逐章查就是 150 次开表） */
  const knownDocs = async (projectPath: string): Promise<Set<string> | null> => {
    const key = asKey(projectPath)
    const cached = docNames.get(key)
    if (cached) return cached
    try {
      const docs = await listDocuments(projectPath)
      const set = new Set(docs.map(doc => String(doc.fileName)))
      docNames.set(key, set)
      return set
    } catch (error) {
      console.warn('[WuQiao KB] 读取库内文档列表失败（本次按未入过处理）:', error)
      return null
    }
  }

  const syncChapter = async (projectPath: string, absPath: string) => {
    if (inFlight.has(absPath)) return
    inFlight.add(absPath)
    try {
      const base = path.basename(absPath)
      /* 只同步「本章被选中的那一份」：`/^第\d+章\.md$/` 这条老正则既不认 `第十二章.md`，
         也不认带标题的 `第3章 开端.md` —— 作者写完搜不到，表现是"知识库好像没更新"。
         一章多版本时也只入一份，避免同一段剧情在检索里出现两次。 */
      if (!isChosenChapterFile(path.dirname(absPath), base)) return

      const stat = fs.statSync(absPath)
      const text = fs.readFileSync(absPath, 'utf-8')
      if (!text.trim()) return

      const hash = fingerprint(text)
      const prev = synced.get(absPath)

      if (!prev || prev.hash === hash) {
        const docs = await knownDocs(projectPath)
        if (docs === null) {
          // 查不了库：有记录的当已入，别空转；没记录的只能老实入
          if (prev) return
        } else if (docs.has(base)) {
          if (!prev || prev.hash !== hash) {
            synced.set(absPath, { size: stat.size, mtimeMs: stat.mtimeMs, hash })
            saveRecords(projectPath)
          }
          return
        } else if (prev) {
          console.warn(`[WuQiao KB] ${base} 有记录但库里没有，重新入库`)
        }
      }

      const result = await importText(text, base, projectPath)
      console.log(`[WuQiao KB] 章节自动入库 ${base}: ${result.success ? `ok ${result.chunkCount ?? 0} 块` : result.error}`)
      if (!result.success) return

      synced.set(absPath, { size: stat.size, mtimeMs: stat.mtimeMs, hash })
      docNames.get(asKey(projectPath))?.add(base)
      saveRecords(projectPath)
    } catch (error) {
      console.warn('[WuQiao KB] 章节自动入库失败:', error)
    } finally {
      inFlight.delete(absPath)
    }
  }

  return {
    attach(projectPath) {
      loadRecords(projectPath)
    },

    detach(projectPath) {
      const prefix = asKey(projectPath)
      for (const [absPath, timer] of timers) {
        if (!asKey(absPath).startsWith(prefix)) continue
        clearTimeout(timer)
        timers.delete(absPath)
      }
    },

    schedule(projectPath, absPath) {
      // 同一个文件上的事件（Windows 一次保存会发好几条）合并成一个定时器
      const pending = timers.get(absPath)
      if (pending) clearTimeout(pending)
      const run = () => {
        timers.delete(absPath)
        /* 冷却：这一章刚入过库就往后排，别让"改一句存一次"变成每秒一次库写。
         * 排到点再判一次 —— 那时内容哈希没变的话 syncChapter 会直接 return，不写库。 */
        const wait = (lastSyncAt.get(absPath) ?? 0) + MIN_INTERVAL_MS - Date.now()
        if (wait > 0) {
          timers.set(absPath, setTimeout(run, wait))
          return
        }
        lastSyncAt.set(absPath, Date.now())
        void syncChapter(projectPath, absPath)
      }
      timers.set(absPath, setTimeout(run, DEBOUNCE_MS))
    },

    async rebuildIfEmpty(projectPath) {
      try {
        if (rebuilt.has(projectPath)) return
        if (fs.existsSync(doneMarker(projectPath))) return

        const stats = await getStats(projectPath)
        if (stats.totalChunks > 0) return

        const chapterDir = path.join(projectPath, '章节内容')
        if (!fs.existsSync(chapterDir)) return

        const countFiles = (dir: string): number => {
          let total = 0
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory()) total += countFiles(path.join(dir, entry.name))
            else if (CHAPTER_EXT.test(entry.name)) total += 1
          }
          return total
        }
        const chapterCount = countFiles(chapterDir)
        if (chapterCount === 0) return

        rebuilt.add(projectPath)
        console.log(`[WuQiao KB] 知识库为空（${chapterCount} 个章节文件），开始建立索引…`)

        /* 只入"每章被选中的那一份"：一章多版本全入，检索同一段剧情会返回两次、
           还会把真正的前文挤掉。判据与界面、工具同一套（pickChapterFiles）。
           子目录里的文件不动——那里的内容不是章节变体，按原样递归入库。 */
        const chosen = new Set(pickChapterFiles(listChapterFileNames(chapterDir)).map((p) => path.join(chapterDir, p.file)))
        const result = await importFolder(chapterDir, projectPath, undefined, undefined, (absPath) =>
          path.resolve(path.dirname(absPath)) === path.resolve(chapterDir) ? chosen.has(absPath) : true,
        )
        if (result.cancelled) {
          console.log(`[WuQiao KB] 索引建立已取消（已入库 ${result.importedCount} 章）`)
          return
        }
        if (result.failedFiles.length > 0) {
          console.warn(`[WuQiao KB] 索引完成但有失败：${result.importedCount} 章成功、${result.failedFiles.length} 章失败，下次打开会重试`)
          rebuilt.delete(projectPath)
          return
        }

        console.log(`[WuQiao KB] 索引完成：${result.importedCount} 章`)
        try {
          fs.mkdirSync(path.join(projectPath, '.wuqiao'), { recursive: true })
          fs.writeFileSync(
            doneMarker(projectPath),
            JSON.stringify({ doneAt: new Date().toISOString(), chapters: result.importedCount }, null, 2),
            'utf-8'
          )
        } catch (error) {
          console.warn('[WuQiao KB] 写完成标记失败（不影响使用）:', error)
        }
      } catch (error) {
        console.warn('[WuQiao KB] 自动建立索引失败:', error)
        rebuilt.delete(projectPath)
      }
    },

    /**
     * 每天最多压一次。
     * 为什么要限频：压缩要扫地、重写 manifest，是重 IO；而它解决的问题（历史版本堆积）
     * 按天累积，一天压一次就够。标记写在书里，跟着书走（换机器也认）。
     */
    async compactIfStale(projectPath) {
      const marker = path.join(projectPath, '.wuqiao', 'kb-compacted.json')
      try {
        try {
          const prev = JSON.parse(fs.readFileSync(marker, 'utf-8')) as { at?: string }
          const at = prev.at ? Date.parse(prev.at) : 0
          if (Number.isFinite(at) && Date.now() - at < 24 * 60 * 60 * 1000) return
        } catch { /* 没有标记 / 坏了 → 当成该压了 */ }

        const result = await compactTables(projectPath)
        if (!result.ok) {
          console.warn('[WuQiao KB] 压缩知识库失败（不影响使用）:', result.error)
          return
        }
        try {
          fs.mkdirSync(path.dirname(marker), { recursive: true })
          fs.writeFileSync(marker, JSON.stringify({ at: new Date().toISOString() }, null, 2), 'utf-8')
        } catch { /* 写不进标记下次再压一遍，无害 */ }
      } catch (error) {
        console.warn('[WuQiao KB] 压缩知识库异常（不影响使用）:', error)
      }
    },
  }
}
