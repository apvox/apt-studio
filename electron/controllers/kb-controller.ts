import { dialog } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { searchKnowledge, getKnowledgeStats, cleanOrphanData } from '../services/knowledge-base'
import { getCurrentProjectPath as dbCurrentProjectPath } from '../database'
import type { HandlerTable } from '../ipc/route'

/** 「当前书」唯一口径：打开项目时写进 database 的那份，不是 recent[0]。 */
function getCurrentProjectPath(): string | null {
  return dbCurrentProjectPath()
}

export const kbRoutes: HandlerTable = {
  /* 检索：写章前注入、助手查前文都走这一条。纯全文，失败直接抛给调用方，不返回空数组装成功。 */
  'kb:search': async ([query, topK]) => {
    const projectPath = getCurrentProjectPath()
    if (!projectPath) return []
    try {
      return await searchKnowledge(query, projectPath, topK ?? 5)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      console.error('[WuQiao KB] 检索失败:', error)
      throw new Error(`知识库检索失败：${reason}`)
    }
  },

  'kb:stats': async () => {
    const projectPath = getCurrentProjectPath()
    if (!projectPath) return { documentCount: 0, totalChunks: 0 }
    return getKnowledgeStats(projectPath)
  },

  'kb:clean-orphans': async () => {
    const projectPath = getCurrentProjectPath()
    if (!projectPath) return { removed: 0, error: '未打开项目' }
    return cleanOrphanData(projectPath)
  },

  /**
   * 素材面板「导入参考书」：选文件 + 复制进 <当前书>/参考书/。
   *
   * 不能让渲染层先 `dialog:select-files` 再 `fs:read-file`：
   * 后者有目录白名单（只允许项目目录/临时目录），桌面上选中的文件会被拒绝，
   * 用户看到的是「这几本没导进来」。文件对话框本身就是授权，复制在主进程完成。
   */
  'materials:import-books': async () => {
    const projectPath = getCurrentProjectPath()
    if (!projectPath) return { success: false, error: '未打开项目' }
    const picked = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      title: '选择要导入的参考书',
      filters: [{ name: '文本文件', extensions: ['txt', 'md'] }],
    })
    if (picked.canceled || picked.filePaths.length === 0) return { success: false, canceled: true }
    const dir = path.join(projectPath, '参考书')
    try {
      fs.mkdirSync(dir, { recursive: true })
    } catch (e) {
      return { success: false, error: `建目录失败：${e instanceof Error ? e.message : String(e)}` }
    }
    const copied: string[] = []
    const failed: string[] = []
    for (const src of picked.filePaths) {
      const name = path.basename(src)
      try {
        if (path.resolve(path.dirname(src)) !== path.resolve(dir)) {
          fs.copyFileSync(src, path.join(dir, name))
        }
        copied.push(name)
      } catch (e) {
        failed.push(`${name}（${e instanceof Error ? e.message : String(e)}）`)
      }
    }
    return { success: copied.length > 0, copied, failed, canceled: false }
  },

  /**
   * 导入语感样本：选文件 + 复制进 <书>/风格样本/。
   * 必须在主进程做：渲染层 fs:read-file 有目录白名单，桌面上挑的文件读不出来。
   */
  'samples:import': async ([bookPath]) => {
    if (!bookPath) return { success: false, error: '没有拿到书目录' }
    const picked = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      title: '选一段真人原文当语感样本（.md / .txt）',
      filters: [{ name: '文本文件', extensions: ['txt', 'md', 'markdown'] }],
    })
    if (picked.canceled || picked.filePaths.length === 0) return { success: false, canceled: true }
    const dir = path.join(bookPath, '风格样本')
    fs.mkdirSync(dir, { recursive: true })
    const copied: string[] = []
    const failed: string[] = []
    for (const src of picked.filePaths) {
      const name = path.basename(src)
      try {
        if (path.dirname(src) !== dir) fs.copyFileSync(src, path.join(dir, name))
        copied.push(name)
      } catch (e) {
        failed.push(`${name}（${String((e as Error)?.message || e)}）`)
      }
    }
    return { success: copied.length > 0, copied, failed }
  },
}
