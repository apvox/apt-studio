/**
 * 项目生命周期的跨模块联动。
 *
 * 只做两件必须由"项目换掉了"触发的事：
 *   · 广播 PROJECT_CHANGED —— 有缓存的一方自己决定要不要重取，不必各自轮询 project-store。
 *     载荷带路径，因为同一时刻内存里可能挂着两本书的路径。
 *   · 关闭项目时清空页签 —— 上一本的页签留在编辑器里会指向下一本并不存在的文件。
 *
 * 磁盘变化引起的页签同步**不在这里**：那是主进程 fs watcher 统一播的
 * `fs:project-changed`，编辑器收到就重读。多一条触发路径并不会更可靠，只会让人
 * 误以为"定稿会刷新编辑器"是这里做的。
 */
import { appEvents } from '../shared/event-bus'
import { useEditorStore } from '../stores/editor-store'
import { useProjectStore } from '../stores/project-store'

/** 项目打开完成后调用：告诉关心方"现在这本书是这本" */
export function onProjectOpened(): void {
  const project = useProjectStore.getState().currentProject
  if (!project) return
  appEvents.publish('PROJECT_CHANGED', { projectPath: project.path })
}

/** 项目关闭：页签全部撤掉，编辑器落到空态 */
export function onProjectClosed(): void {
  useEditorStore.getState().closeAllTabs()
}
