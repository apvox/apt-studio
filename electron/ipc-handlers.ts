/**
 * 通道挂载的组合根。
 *
 * 每条通道的处理逻辑住在各自控制器里，这里只回答一个问题：**哪些表在启动时挂上去**。
 * 于是"主进程一共对外开了哪些口子"可以在一屏内看完，而不用顺着 90 多条 handle 去找。
 *
 * 两类入口并存，理由不同：
 *   · 路由表（`*Routes`）——纯粹的"通道名 → 处理体"，没有启动期副作用，挂载即完成；
 *   · 注册函数（`registerX`）——controller 同时要建立只做一次的运行时（文件监听与知识库
 *     同步、终端 PTY 桥、锁的定时器）。这些运行时随注册一起建立，把它们和通道拆开反而
 *     会出现"表已经导出了、运行时还没起来"的空窗期。
 */
import { ensureWuQiaoHome } from './utils/config-utils'
import { mountInvoke, type HandlerTable } from './ipc/route'

import { dialogRoutes } from './controllers/dialog-controller'
import { exportRoutes } from './controllers/export-controller'
import { configRoutes } from './controllers/config-controller'
import { dbRoutes } from './controllers/db-controller'
import { fsRoutes } from './controllers/fs-controller'
import { kbRoutes } from './controllers/kb-controller'
import { importRoutes } from './controllers/import-controller'
import { sourceRoutes } from './controllers/source-controller'
import { skillsRoutes } from './controllers/skills-controller'
import { sessionRoutes } from './controllers/session-controller'
import { llmRoutes, startModelWatching } from './controllers/llm-controller'

import { startProjectSubsystems, projectRoutes } from './controllers/project-controller'
import { registerLockHandlers } from './lock-service'
import { registerTerminalHandlers } from './terminal-service'

/** 组合根里第二项是日志前缀：出错时一眼能看出是哪一支 */
export const ROUTE_TABLES: ReadonlyArray<readonly [string, HandlerTable]> = [
  ['dialog', dialogRoutes],
  ['export', exportRoutes],
  ['config', configRoutes],
  ['db', dbRoutes],
  ['fs', fsRoutes],
  ['kb', kbRoutes],
  ['import', importRoutes],
  ['source', sourceRoutes],
  ['skills', skillsRoutes],
  ['session', sessionRoutes],
  ['llm', llmRoutes],
  ['project', projectRoutes],
]

export function mountIpc(): void {
  // 全局目录结构必须先存在：控制器的第一件事都是往里读写
  ensureWuQiaoHome()

  for (const [owner, table] of ROUTE_TABLES) mountInvoke(owner, table)

  // models.json 的监听要显式启动：它不随表挂载发生，且必须在通道可用之后才建立，
  // 否则窗口刚起来就收到一次广播时，渲染侧还没订阅
  startModelWatching()

  // 项目集群：书籍与章节两批通道、文件监听、知识库同步都在这一次装配里建立
  startProjectSubsystems()
  // 加密锁的自动上锁定时器
  registerLockHandlers()
  // 底部命令面板的 PTY：注册即建立终端桥
  registerTerminalHandlers()
}
