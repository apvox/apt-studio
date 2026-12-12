/**
 * 关窗前的最后一次落盘。
 *
 * 为什么需要它：正文编辑器的自动保存是 800ms 防抖，组件卸载时的补写是异步 IPC——
 * 点关闭时窗口先被销毁，那条 IPC 根本没有机会送到主进程，最后一批字直接消失。
 * 所以关窗要走一次握手：主进程拦下 close → 渲染层把所有未保存内容真正写进磁盘 →
 * 回一个确认 → 主进程才真正关闭。
 *
 * 这里不做"超时就算成功"：写失败会把失败的文件名带回主进程日志，窗口仍然关闭
 * （用户已经明确点了关闭），但不会假装保存成功。
 */
import { host } from './ipc-client'
import { useEditorStore } from '../stores/editor-store'
import { useAgentStore } from '../stores/agent-store'
import { saveConversations } from '../stores/agent/persist'

let closing = false

async function flushEditorTabs(): Promise<string[]> {
  const failed: string[] = []
  const tabs = useEditorStore.getState().tabs
  for (const tab of tabs) {
    if (!tab.dirty || !tab.filePath) continue
    try {
      const result = await host.invoke('fs:write-file', tab.filePath, tab.content ?? '')
      if (!result?.success) {
        failed.push(`${tab.filePath}（${result?.error || '写入失败'}）`)
        continue
      }
      useEditorStore.getState().clearDirty(tab.id)
    } catch (e) {
      failed.push(`${tab.filePath}（${e instanceof Error ? e.message : String(e)}）`)
    }
  }
  return failed
}

/** 主进程发来 app:before-close 时调用；返回写失败的文件（空数组 = 全部写成功） */
export async function flushBeforeClose(): Promise<string[]> {
  if (closing) return []
  closing = true
  try {
    const failed = await flushEditorTabs()
    // 会话是 localStorage 同步写；这里调一次保证最后 5 秒窗口内的流式内容也落盘
    saveConversations(useAgentStore.getState().conversations)
    if (failed.length > 0) {
      console.error('[close-guard] 以下文件没能写入磁盘：\n' + failed.join('\n'))
    }
    return failed
  } finally {
    await host.invoke('window:close-ready').catch(() => false)
  }
}
