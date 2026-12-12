/**
 * Agent API 桥接层 — 渲染进程侧
 *
 * 供主进程 Agent API Server 通过 webContents.executeJavaScript 调用。
 * 旧引擎清理：删除 __agentWorkflowHandler / __agentBatchGenerateHandler /
 *   __agentWorkflowStatusHandler / __agentRespondHandler（旧工作流桥——工作流体系已移除）。
 *   保留助手/项目 API：打开/静默打开/创建/更新配置/对话。
 */
// 本文件的 handler 全部通过 `window.__agent*Handler` 暴露给主进程的 executeJavaScript，
// 只有下面这一处需要主动向主进程发通道（静默打开时必须补起文件监听），所以只依赖 host。
import { host } from './ipc-client'

/** 注册 Agent API 桥接 IPC（在 App 初始化时调用） */
export function registerAgentAPIBridge(): void {
  /* 这里不要第一行的 `host.send('agent:bridge-ready', {})`。
   *
   * 那是个"渲染侧就绪"的握手，但**主进程从来没接过它**（全项目零 `ipcMain.on`）。
   * 它属于「做法换了、旧机制没撤」那一类：
   *   主进程调这些 `__agent*Handler` 时用的是 **`?.()` 可选链 + best-effort**
   *   （`electron/agent-api.ts` 里 `executeJavaScript('window.__agentChatHandler?.(...)')`，
   *    兜底文案还写着 'renderer 未注册 __agentChatHandler'）——
   *   **"等就绪信号"这个需求已经被"没准备好就静默跳过"取代了，那个信号没人需要。**
   * → 连通道的类型声明和白名单一起删了（见 shared/ipc-channels.ts 里那段说明）。
   *
   * **本函数其余部分（下面那些 `window.__agent*Handler`）一个字都不能动** ——
   *   它们是**活的**：`electron/agent-api.ts` 真的在用 `executeJavaScript` 调它们。 */

  // 发布前清理：调试日志的 __agentDebugLogHandler / __agentDebugClearHandler
  // 与主进程 /api/debug/* 已一起删除，正式版不再向 HTTP 面暴露调试读写。

  // 项目打开（通过store确保currentProject被设置）
  (window as unknown as Record<string, unknown>).__agentProjectOpenHandler = async (projectPath: string) => {
    const { useProjectStore } = await import('../stores/project-store')
    const result = await useProjectStore.getState().enterProject(projectPath)
    return { success: result, project: useProjectStore.getState().currentProject }
  }

  // 静默打开（API专用）——只设置 currentProject，不切视图/不刷新文件树/不loading
  // 修复: API 批量生文时 GUI 卡封面(每次open触发完整GUI切换: loading+文件树+sidebar)
  ;(window as unknown as Record<string, unknown>).__agentProjectOpenSilentHandler = async (projectPath: string) => {
    const result = await host.invoke('project:open', projectPath)
    if (result.success && result.project) {
      const { useProjectStore } = await import('../stores/project-store')
      useProjectStore.setState({ currentProject: result.project as import('../shared/ipc-channels').ProjectData, loading: false })
      // 修复补启动项目文件监听——对齐完整 enterProject。
      //   否则 API 打开项目时 fs.watch 不工作：助手写章后章节不会自动入知识库。
      const proj = result.project as { path?: string }
      if (proj?.path) {
        void host.invoke('project:watch-start', proj.path).catch(() => {})
      }
      return { success: true, project: result.project }
    }
    return { success: false, error: result?.error || '打开失败' }
  }

  // 创建项目
  ;(window as unknown as Record<string, unknown>).__agentCreateProjectHandler = async (
    name: string, projectPath: string, genre: string, targetAudience: string
  ) => {
    const { useProjectStore } = await import('../stores/project-store')
    return useProjectStore.getState().buildProject({ name, path: projectPath, genre, targetAudience })
  }

  // 更新项目配置
  ;(window as unknown as Record<string, unknown>).__agentUpdateConfigHandler = async (
    config: Record<string, unknown>
  ) => {
    const { useProjectStore } = await import('../stores/project-store')
    const project = useProjectStore.getState().currentProject
    if (!project) throw new Error('未打开项目')
    useProjectStore.getState().patchNovelConfig(config as unknown as import('../shared/ipc-channels').NovelConfig)
    /* 落库失败必须回失败：persistProject() 现在会因为「库没开/行不存在」返回 false，
     * 以前忽略返回值，接口永远回 success:true —— 调用方以为配置改了，其实没写盘。 */
    const saved = await useProjectStore.getState().persistProject()
    return saved ? { success: true } : { success: false, error: '配置没有保存到磁盘（项目数据库未打开或写入失败）' }
  }

  // V50: 助手对话入口（主进程 /api/agent/chat 调用）——一句话驱动完整小说 agent
  ;(window as unknown as Record<string, unknown>).__agentChatHandler = async (message: string) => {
    const { useAgentStore } = await import('../stores/agent-store')
    try {
      await useAgentStore.getState().submit(message)
      const conv = useAgentStore.getState().getActiveConversation()
      const assistantMsgs = (conv?.messages ?? []).filter(m => m.role === 'assistant' && m.content)
      const last = assistantMsgs[assistantMsgs.length - 1]
      return {
        success: true,
        reply: (last?.content ?? '').slice(0, 4000),
        toolCalls: (last?.toolCalls ?? []).length,
      }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  }
}
