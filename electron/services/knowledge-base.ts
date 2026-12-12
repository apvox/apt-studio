/**
 * 知识库（主进程）：分块入库 + 全文检索。
 * 不做向量：写章前只查“提到了谁/哪个伏笔”，词面匹配足够，且不用起任何模型服务。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  addChunks,
  removeDocument as removeDocFromStore,
  removeChapterFromKnowledge as removeChapterFromStore,
  search as storeSearch,
  listDocuments as storeListDocuments,
  getStats as storeGetStats,
  removeChunksByFileName,
  cleanOrphans,
} from './kb-store'

/** 按句切块：500 字一块、重叠 50 字，让跨块的句子仍能被检索到。 */
export function chunkText(text: string, chunkSize = 500, overlap = 50): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim()
  if (!clean) return []
  if (clean.length <= chunkSize) return [clean]

  const chunks: string[] = []
  const sentences = clean.split(/(?<=[。！？…\n])/)
  let buf = ''
  for (const s of sentences) {
    if (buf.length + s.length > chunkSize && buf.length > 0) {
      chunks.push(buf)
      // 重叠：把尾巴留到下一块开头
      buf = buf.length > overlap ? buf.slice(-overlap) : ''
    }
    buf += s
  }
  if (buf.trim()) chunks.push(buf)
  return chunks
}

function parseChapterMetaFromFileName(fileName: string): { chapterNumber?: number; chapterTitle?: string } | undefined {
  const full = fileName.match(/^第(\d+)章\s+(.+?)\s+(正文|要点|蓝图)\.md$/)
  if (full) return { chapterNumber: parseInt(full[1]), chapterTitle: full[2] }
  const simple = fileName.match(/^第(\d+)章\s*\.md$/i)
  if (simple) return { chapterNumber: parseInt(simple[1]) }
  const suffixed = fileName.match(/^第(\d+)章\s*[-_].*\.md$/i)
  if (suffixed) return { chapterNumber: parseInt(suffixed[1]) }
  return undefined
}

/** 入库单文件：先写新，成功后再清同名旧 docId 的残留。 */
export async function importDocument(
  filePath: string,
  projectPath: string,
  onProgress?: (progress: number, message: string) => void,
  shouldCancel?: () => boolean,
): Promise<{ success: boolean; docId?: string; chunkCount?: number; error?: string; cancelled?: boolean }> {
  try {
    if (shouldCancel?.()) return { success: false, error: '已取消', cancelled: true }

    const fileName = path.basename(filePath)
    const ext = path.extname(filePath).toLowerCase()
    if (!['.txt', '.md', '.markdown'].includes(ext)) {
      return { success: false, error: `不支持的文件类型: ${ext}，仅支持 .txt / .md` }
    }

    onProgress?.(5, `正在读取 ${fileName}...`)
    const content = fs.readFileSync(filePath, 'utf-8')
    if (!content.trim()) return { success: false, error: '文件内容为空' }
    if (shouldCancel?.()) return { success: false, error: '已取消', cancelled: true }

    onProgress?.(10, '正在分块...')
    const chunks = chunkText(content)
    const docId = randomUUID()

    onProgress?.(80, '正在保存...')
    const result = await addChunks(projectPath, docId, fileName, chunks, filePath, parseChapterMetaFromFileName(fileName))
    if (!result.success) return { success: false, error: result.error }

    try {
      const dedup = await removeChunksByFileName(projectPath, fileName, docId)
      if (dedup.removed > 0) console.log(`[WuQiao KB] 去重: 清理「${fileName}」旧残留 ${dedup.removed} 条`)
    } catch (e) {
      console.warn('[WuQiao KB] 清理旧残留失败（新数据已写入）:', e)
    }

    onProgress?.(100, `已导入 ${fileName}（${chunks.length} 个块）`)
    return { success: true, docId, chunkCount: chunks.length }
  } catch (error) {
    return { success: false, error: String(error) }
  }
}

/** 直接入库一段文本（定稿后自动索引走这里）。 */
export async function importText(
  text: string,
  fileName: string,
  projectPath: string,
): Promise<{ success: boolean; docId?: string; chunkCount?: number; error?: string }> {
  try {
    if (!text.trim()) return { success: false, error: '文本内容为空' }
    const chunks = chunkText(text)
    const docId = randomUUID()
    const result = await addChunks(projectPath, docId, fileName, chunks, undefined, parseChapterMetaFromFileName(fileName))
    if (!result.success) return { success: false, error: result.error }
    try {
      await removeChunksByFileName(projectPath, fileName, docId)
    } catch (e) {
      console.warn('[WuQiao KB] 清理旧残留失败（新数据已写入）:', e)
    }
    return { success: true, docId, chunkCount: chunks.length }
  } catch (error) {
    return { success: false, error: String(error) }
  }
}

/** 批量入库目录（递归 .txt / .md）。纯文本入库很快，不再需要章节间歇息。
 *
 * `accept` 是给"库被清空后自动重建"用的过滤器：章节目录里同一章可能有多个版本，
 * 重建时只该入被选中的那一份（否则检索同一段剧情返回两次）。不传 = 全部入库。 */
export async function importFolder(
  folderPath: string,
  projectPath: string,
  onProgress?: (current: number, total: number, fileName: string) => void,
  shouldCancel?: () => boolean,
  accept?: (absPath: string, fileName: string) => boolean,
): Promise<{ success: boolean; importedCount: number; failedFiles: string[]; error?: string; cancelled?: boolean }> {
  try {
    const collect = (dir: string): string[] => {
      const out: string[] = []
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) out.push(...collect(full))
        else if (/\.(txt|md|markdown)$/i.test(entry.name)) out.push(full)
      }
      return out
    }

    const files = collect(folderPath).filter((full) => (accept ? accept(full, path.basename(full)) : true))
    if (files.length === 0) return { success: true, importedCount: 0, failedFiles: [] }

    const failedFiles: string[] = []
    let importedCount = 0
    for (let i = 0; i < files.length; i++) {
      if (shouldCancel?.()) return { success: true, importedCount, failedFiles, cancelled: true }
      const filePath = files[i]
      const fileName = path.basename(filePath)
      onProgress?.(i + 1, files.length, fileName)
      const result = await importDocument(filePath, projectPath, undefined, shouldCancel)
      if (result.cancelled) return { success: true, importedCount, failedFiles, cancelled: true }
      if (result.success) importedCount++
      else failedFiles.push(fileName)
    }
    return { success: true, importedCount, failedFiles }
  } catch (error) {
    return { success: false, importedCount: 0, failedFiles: [], error: String(error) }
  }
}

export function listDocuments(projectPath: string) {
  return storeListDocuments(projectPath)
}

export async function removeDocument(docId: string, projectPath: string): Promise<boolean> {
  return removeDocFromStore(projectPath, docId)
}

/** 删章后清掉该章在库里的块与文档记录（按标题文件名匹配） */
export async function removeChapterDocument(fileName: string, projectPath: string): Promise<{ success: boolean; removed: number }> {
  return removeChapterFromStore(projectPath, fileName)
}

export async function getKnowledgeStats(projectPath: string): Promise<{ documentCount: number; totalChunks: number }> {
  return storeGetStats(projectPath)
}

export async function cleanOrphanData(projectPath: string): Promise<{ removed: number; error?: string }> {
  return cleanOrphans(projectPath)
}

/** 全文检索（写章前注入用）。 */
export async function searchKnowledge(
  query: string,
  projectPath: string,
  topK = 5,
  chapterScope?: [number, number],
): Promise<Array<{ text: string; score: number; fileName: string }>> {
  return storeSearch(projectPath, query, topK, chapterScope)
}
