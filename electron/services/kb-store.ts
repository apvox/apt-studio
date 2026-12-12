/**
 * 知识库存储（LanceDB · 纯全文检索）。
 *
 * 只做两件事：分块入库、按词面召回。不生成向量、不起本地模型服务——
 * 写小说真正要查的是人名/地名/招式/伏笔这类确定词，词面匹配比语义更准，也更快。
 * 存储：`{书}/.wuqiao/lancedb/`（表 chunks / documents）。
 */
import * as lancedb from '@lancedb/lancedb'
import { Field, Int32, Utf8, Schema as ArrowSchema } from 'apache-arrow'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export interface ChunkRecord {
  [key: string]: unknown
  id: string
  docId: string
  fileName: string
  chapterNumber?: number | null
  chapterTitle?: string | null
  text: string
  chunkIndex: number
  totalChunks: number
  importedAt: string
}

export interface DocumentInfo {
  [key: string]: unknown
  id: string
  fileName: string
  importedAt: string
  chunkCount: number
  filePath: string
}

export interface SearchResult {
  text: string
  score: number
  fileName: string
}

export interface KBStats {
  documentCount: number
  totalChunks: number
}

const TABLE_NAME = 'chunks'
const DOCS_TABLE_NAME = 'documents'

/** 可选字段一律给 null 占位：lancedb 按数据推 schema，undefined 会把列整列丢掉。 */
const REQUIRED_FIELDS = ['id', 'docId', 'fileName', 'chapterNumber', 'chapterTitle', 'text', 'chunkIndex', 'totalChunks', 'importedAt']

function chunkSchema(): ArrowSchema {
  return new ArrowSchema([
    new Field('id', new Utf8()),
    new Field('docId', new Utf8()),
    new Field('fileName', new Utf8()),
    new Field('chapterNumber', new Int32(), true),
    new Field('chapterTitle', new Utf8(), true),
    new Field('text', new Utf8()),
    new Field('chunkIndex', new Int32()),
    new Field('totalChunks', new Int32()),
    new Field('importedAt', new Utf8()),
  ])
}

function escapeSql(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "''")
}

function isTableDataMissing(tableDir: string): boolean {
  try {
    if (!fs.existsSync(tableDir)) return false
    let dataFiles = 0
    const walk = (dir: string, depth: number) => {
      if (depth > 4 || dataFiles > 0) return
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) {
          if (e.name.startsWith('_')) continue
          walk(p, depth + 1)
        } else if (/\.(lance|arrow)$/i.test(e.name)) {
          dataFiles++
          return
        }
      }
    }
    walk(tableDir, 0)
    return dataFiles === 0
  } catch {
    return false
  }
}

/** 坏表（只剩元数据）改名隔离，不删：下次入库会自动重建。 */
function healCorruptedDataset(projectPath: string): void {
  const dbPath = path.join(projectPath, '.wuqiao', 'lancedb')
  if (!fs.existsSync(dbPath)) return
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  closeConnection(projectPath)
  for (const name of [TABLE_NAME, DOCS_TABLE_NAME]) {
    const dir = path.join(dbPath, `${name}.lance`)
    if (!isTableDataMissing(dir)) continue
    try {
      fs.renameSync(dir, `${dir}.corrupt-${stamp}`)
      console.warn(`[WuQiao KB] 表 ${name} 数据缺失，已隔离（可回退），下次入库重建`)
    } catch (e) {
      console.error(`[WuQiao KB] 隔离坏表 ${name} 失败:`, e)
    }
  }
}

// ===== 连接池 =====

const connectionPool = new Map<string, lancedb.Connection>()
const pendingConnections = new Map<string, Promise<lancedb.Connection>>()
const healedProjects = new Set<string>()

export async function getConnection(projectPath: string): Promise<lancedb.Connection> {
  const dbPath = path.join(projectPath, '.wuqiao', 'lancedb')
  if (!healedProjects.has(dbPath)) {
    healedProjects.add(dbPath)
    try { healCorruptedDataset(projectPath) } catch { /* 体检失败不影响主流程 */ }
  }
  const cached = connectionPool.get(dbPath)
  if (cached) return cached
  const inFlight = pendingConnections.get(dbPath)
  if (inFlight) return inFlight

  const task = (async () => {
    fs.mkdirSync(dbPath, { recursive: true })
    const db = await lancedb.connect(dbPath)
    connectionPool.set(dbPath, db)
    return db
  })()
  pendingConnections.set(dbPath, task)
  try {
    return await task
  } finally {
    pendingConnections.delete(dbPath)
  }
}

/** 先摘出连接池再关：否则关闭窗口里新请求会拿到正在关闭的连接。 */
export function closeConnection(projectPath: string): void {
  const dbPath = path.join(projectPath, '.wuqiao', 'lancedb')
  const conn = connectionPool.get(dbPath)
  if (!conn) return
  connectionPool.delete(dbPath)
  try {
    void Promise.resolve(conn.close()).catch(() => { /* 已关 */ })
  } catch { /* 同步抛出也不该冒泡到删书流程 */ }
}

// ===== 写入 =====

export async function addChunks(
  projectPath: string,
  docId: string,
  fileName: string,
  chunks: string[],
  filePath?: string,
  metadata?: { chapterNumber?: number; chapterTitle?: string },
): Promise<{ success: boolean; chunkCount: number; error?: string }> {
  try {
    const db = await getConnection(projectPath)
    const now = new Date().toISOString()
    const records: ChunkRecord[] = chunks.map((text, i) => ({
      id: randomUUID(),
      docId,
      fileName,
      text,
      chunkIndex: i,
      totalChunks: chunks.length,
      importedAt: now,
      chapterNumber: metadata?.chapterNumber ?? null,
      chapterTitle: metadata?.chapterTitle ?? null,
    }))

    const tableNames = await db.tableNames()
    if (tableNames.includes(TABLE_NAME)) {
      const table = await db.openTable(TABLE_NAME)
      const fields = (await table.schema()).fields.map(f => f.name)
      const pureText = fields.every(f => REQUIRED_FIELDS.includes(f)) && REQUIRED_FIELDS.every(f => fields.includes(f))
      if (pureText) {
        await table.add(records)
      } else {
        /* 旧表带 vector 列（混合检索时代）。知识库是派生数据，源文件都还在——
           直接换新表，下次打开书会自动重新入库，不需要保留半向量半文本的残表。 */
        await db.dropTable(TABLE_NAME)
        await db.createTable(TABLE_NAME, records, { schema: chunkSchema() })
      }
    } else {
      await db.createTable(TABLE_NAME, records, { schema: chunkSchema() })
    }

    const docInfo: DocumentInfo = { id: docId, fileName, importedAt: now, chunkCount: chunks.length, filePath: filePath || '' }
    if (tableNames.includes(DOCS_TABLE_NAME)) {
      const docsTable = await db.openTable(DOCS_TABLE_NAME)
      try {
        await docsTable.delete(`fileName = '${escapeSql(fileName)}'`)
      } catch { /* 表空或无匹配 */ }
      await docsTable.add([docInfo])
    } else {
      await db.createTable(DOCS_TABLE_NAME, [docInfo])
    }

    try {
      const chunksTable = await db.openTable(TABLE_NAME)
      await chunksTable.createIndex('text', { config: lancedb.Index.fts() })
    } catch { /* 索引已存在 */ }

    return { success: true, chunkCount: chunks.length }
  } catch (error) {
    console.error('[WuQiao KB] 写入失败:', error)
    return { success: false, chunkCount: 0, error: String(error) }
  }
}

export async function removeDocument(projectPath: string, docId: string): Promise<boolean> {
  try {
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    if (tableNames.includes(TABLE_NAME)) {
      const table = await db.openTable(TABLE_NAME)
      await table.delete(`docId = '${escapeSql(docId)}'`)
    }
    if (tableNames.includes(DOCS_TABLE_NAME)) {
      const docsTable = await db.openTable(DOCS_TABLE_NAME)
      await docsTable.delete(`id = '${escapeSql(docId)}'`)
    }
    return true
  } catch (e) {
    console.error('[WuQiao KB] 删除文档失败:', e)
    return false
  }
}

/** 删某一章在知识库里的全部痕迹：正文块 + 文档记录。
 *  删章后不清理的话，下一章写作仍会把已删章节当"前文"注入，
 *  模型会引用一段用户已经删掉的剧情。 */
export async function removeChapterFromKnowledge(projectPath: string, fileName: string): Promise<{ success: boolean; removed: number }> {
  try {
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    let removed = 0
    if (tableNames.includes(TABLE_NAME)) {
      const table = await db.openTable(TABLE_NAME)
      const predicate = `fileName = '${escapeSql(fileName)}'`
      const before = await table.countRows(predicate)
      if (before > 0) await table.delete(predicate)
      removed = before
    }
    if (tableNames.includes(DOCS_TABLE_NAME)) {
      const docs = await db.openTable(DOCS_TABLE_NAME)
      await docs.delete(`fileName = '${escapeSql(fileName)}'`).catch(() => undefined)
    }
    return { success: true, removed }
  } catch (e) {
    console.error('[WuQiao KB] removeChapterFromKnowledge 失败:', e)
    return { success: false, removed: 0 }
  }
}

/** 删同名旧块，但保留本次刚写入的 docId（否则会把新数据一起删掉）。 */export async function removeChunksByFileName(
  projectPath: string,
  fileName: string,
  keepDocId?: string,
): Promise<{ success: boolean; removed: number }> {
  try {
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    if (!tableNames.includes(TABLE_NAME)) return { success: true, removed: 0 }
    const table = await db.openTable(TABLE_NAME)
    const predicate = keepDocId
      ? `fileName = '${escapeSql(fileName)}' AND docId != '${escapeSql(keepDocId)}'`
      : `fileName = '${escapeSql(fileName)}'`
    const before = await table.countRows(predicate)
    if (before === 0) return { success: true, removed: 0 }
    await table.delete(predicate)
    return { success: true, removed: before }
  } catch (e) {
    console.error('[WuQiao KB] removeChunksByFileName 失败:', e)
    return { success: false, removed: 0 }
  }
}

// ===== 检索 =====

/** 中文查询没有空格：先按标点切，再用 ICU 分词，人名保底取前两字。 */
export function queryTerms(queryText: string): string[] {
  const segments = queryText
    .split(/[\s,，。；;、.！!？?：:""''（）()《》【】]+/)
    .map(t => t.trim())
    .filter(Boolean)
  const terms: string[] = []
  for (const seg of segments) {
    if (seg.length >= 2 && !/[\u4e00-\u9fa5]/.test(seg)) {
      terms.push(seg)
      continue
    }
    let words: string[] = []
    try {
      const seger = new Intl.Segmenter('zh-Hans', { granularity: 'word' })
      words = [...seger.segment(seg)].filter(s => s.isWordLike && s.segment.length >= 2).map(s => s.segment)
    } catch { /* 老 Node 没有 Segmenter：退回整段 */ }
    if (seg.length >= 2 && !words.some(w => seg.startsWith(w))) terms.push(seg.slice(0, 2))
    if (words.length) terms.push(...words)
    else if (seg.length < 2) terms.push(seg)
  }
  const unique = [...new Set(terms)]
  return unique.length > 0 ? unique.slice(0, 6) : [queryText.trim()].filter(Boolean)
}

export async function search(
  projectPath: string,
  queryText: string,
  topK = 5,
  chapterScope?: [number, number],
): Promise<SearchResult[]> {
  const q = (queryText || '').trim()
  if (!q) return []
  const db = await getConnection(projectPath)
  const tableNames = await db.tableNames()
  if (!tableNames.includes(TABLE_NAME)) return []
  const table = await db.openTable(TABLE_NAME)

  const terms = queryTerms(q)
  /* LIKE 里 % / _ 是通配符，而 DataFusion 不支持 ESCAPE 子句 —— 直接把它们剔掉，
     否则用户搜「50%」会变成匹配全部。 */
  const like = terms
    .map(t => t.replace(/[%_\\]/g, '').trim())
    .filter(Boolean)
    .map(t => `text LIKE '%${escapeSql(t)}%'`)
  const filter = [like.join(' OR ') || '1=1']
  if (chapterScope) filter.push(`chapterNumber >= ${chapterScope[0]} AND chapterNumber <= ${chapterScope[1]}`)

  const raw = await table.query().filter(filter.join(' AND ')).limit(Math.max(topK * 8, 20)).toArray()
  return raw
    .map((r: { text?: string; fileName?: string }) => {
      const text = r.text || ''
      const hits = terms.filter(t => text.includes(t)).length
      // 命中词占比为主，块越靠前略微加权：同一章的多个块不会全挤在一起
      const density = hits / terms.length
      return { text, fileName: r.fileName || '', score: density }
    })
    .filter(r => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
}

// ===== 元信息 =====

export async function listDocuments(projectPath: string): Promise<DocumentInfo[]> {
  try {
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    if (!tableNames.includes(DOCS_TABLE_NAME)) return []
    const docsTable = await db.openTable(DOCS_TABLE_NAME)
    return (await docsTable.query().toArray()) as DocumentInfo[]
  } catch {
    return []
  }
}

export async function getStats(projectPath: string): Promise<KBStats> {
  try {
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    let documentCount = 0
    let totalChunks = 0
    if (tableNames.includes(DOCS_TABLE_NAME)) {
      documentCount = await (await db.openTable(DOCS_TABLE_NAME)).countRows()
    }
    if (tableNames.includes(TABLE_NAME)) {
      totalChunks = await (await db.openTable(TABLE_NAME)).countRows()
    }
    return { documentCount, totalChunks }
  } catch {
    return { documentCount: 0, totalChunks: 0 }
  }
}

/** 清掉 docId 在 documents 表里不存在的块（崩溃留下的半截数据）。 */
export async function cleanOrphans(projectPath: string): Promise<{ removed: number; error?: string }> {
  try {
    const db = await getConnection(projectPath)
    const tableNames = await db.tableNames()
    if (!tableNames.includes(TABLE_NAME)) return { removed: 0 }
    const chunksTable = await db.openTable(TABLE_NAME)
    const allChunks = await chunksTable.query().select(['docId']).toArray()
    if (allChunks.length === 0) return { removed: 0 }

    const validDocIds = new Set<string>()
    if (tableNames.includes(DOCS_TABLE_NAME)) {
      const docs = await (await db.openTable(DOCS_TABLE_NAME)).query().select(['id']).toArray()
      for (const d of docs) validDocIds.add((d as { id: string }).id)
    }
    const orphans = new Set<string>()
    for (const c of allChunks) {
      const id = (c as { docId: string }).docId
      if (!validDocIds.has(id)) orphans.add(id)
    }
    let removed = 0
    for (const docId of orphans) {
      try {
        const before = await chunksTable.countRows(`docId = '${escapeSql(docId)}'`)
        await chunksTable.delete(`docId = '${escapeSql(docId)}'`)
        removed += before
      } catch (e) {
        console.warn('[WuQiao KB] 清理孤儿块失败:', docId, e)
      }
    }
    return { removed }
  } catch (e) {
    return { removed: 0, error: String(e) }
  }
}

/**
 * 合并小文件 + 清掉旧版本。
 *
 * 为什么需要：自动入库是「先插新块、再删同名旧块」，而 Lance 的每次写入/删除都会新开一个
 * **版本**（数据文件 + manifest），旧版本不主动清就一直躺在 `.wuqiao/lancedb` 里。
 * 作者边写边改，一天几十次入库就能让库目录比正文大一个数量级 —— 这是磁盘占用，
 * 也会让检索变慢（碎片越多扫描越散）。
 *
 * 只清 24 小时前的版本：另一个窗口/引擎刚写的版本不动，避免和正在进行的检索打架。
 * 失败一律吞掉（返回 ok:false）——压缩是维护动作，不能反过来把库弄坏。
 */
export async function compactTables(projectPath: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const db = await getConnection(projectPath)
    const names = await db.tableNames()
    const olderThan = new Date(Date.now() - 24 * 60 * 60 * 1000)
    for (const name of [TABLE_NAME, DOCS_TABLE_NAME]) {
      if (!names.includes(name)) continue
      try {
        const table = await db.openTable(name)
        await table.optimize({ cleanupOlderThan: olderThan })
      } catch (e) {
        console.warn(`[WuQiao KB] 压缩 ${name} 失败（不影响使用）:`, e)
      }
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}
