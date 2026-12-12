import { closeProjectDatabase } from '../database'
import { ProjectCoreRepository } from '../repositories/project-core-repository'
import { LLMHistoryRepository } from '../repositories/llm-repository'
import { setProjectRoot } from './fs-controller'
import type { HandlerTable } from '../ipc/route'

/**
 * 书库里只剩两张表：project_core（架构文件导航）和 llm_calls（调用统计）。
 * 设定、章节、伏笔、时间线都是书目录里的 md 文件，不进库。
 */
const failed = (error: unknown) => ({ success: false as const, error: String(error) })

/**
 * 仓储写命令统一包一层：命令本身只管动库，异常在这里转成返回信封并留日志。
 * 记一次调用与清调用记录两条通道的失败形状一致，各自写一遍 try/catch 只会让分支重复。
 */
function runRepositoryCommand(
  action: () => void,
  label: string,
): { success: boolean; error?: string } {
  try {
    action()
    return { success: true }
  } catch (error) {
    console.error(`[db] ${label}失败:`, error)
    return failed(error)
  }
}

export const dbRoutes: HandlerTable = {
  'db:close': async () => {
    closeProjectDatabase()
    setProjectRoot(null)
    return { success: true }
  },

  'db:project-core-get': async () => {
    try {
      return ProjectCoreRepository.get()
    } catch (error) {
      console.error('[db] 读取 project_core 失败:', error)
      return null
    }
  },

  'db:project-core-update': async ([data]) => {
    try {
      if (!ProjectCoreRepository.update(data)) {
        // 库没开 / 行不存在 —— 一个字都没写。不能回 success，否则是把「写丢」说成「存了」。
        return { success: false as const, error: '项目数据库没有打开（先打开一本书），这次配置没有保存' }
      }
      return { success: true }
    } catch (error) {
      console.error('[db] 更新 project_core 失败:', error)
      return failed(error)
    }
  },

  'db:log-llm-call': ([call]) =>
    runRepositoryCommand(() => LLMHistoryRepository.logCall(call), '记录模型调用'),

  /** 传会话 id 删该会话记录；不传就清空全部（「清空所有对话」） */
  'db:delete-llm-calls': ([conversationId]) =>
    runRepositoryCommand(
      () => {
        if (conversationId == null) LLMHistoryRepository.deleteAll()
        else LLMHistoryRepository.deleteByConversation(conversationId)
      },
      '删除模型调用记录',
    ),
}
