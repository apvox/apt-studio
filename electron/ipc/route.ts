/**
 * 主进程通道的挂载层。
 *
 * 存在的理由只有一个：通道的"接线"不该由每个业务文件各自完成。
 * 如果每条通道都自己写 `ipcMain.handle` + 自己的 try/catch + 自己的日志前缀，
 * 那么"错误怎么变成返回值""哪个通道慢了"这两件事就散在九十多个地方，
 * 排查时只能一条条读。这里把它们收成一份：
 *
 *   · 参数按契约表里的**元组**传进来（`args` 就是 `InvokeMap[C]['args']`），
 *     业务函数不必再逐个写 `(_event, a, b, c)`，也不会把参数顺序写错；
 *   · 业务抛出的错误只在这里兜一次：记一条带通道名的日志，再把可读原因抛回渲染层。
 *     抛回去而不是吞成 undefined，是因为调用方的 `await` 本来就该 reject——
 *     悄悄返回 undefined 只会把问题推迟到界面上"点了没反应"；
 *   · 慢通道打一条日志。界面卡住时，这两行日志是唯一的线索。
 *
 * 业务文件因此只描述"这条通道要做什么"，不再关心"怎么注册"。
 */
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import type { CastChannel, CastMap, InvokeChannel, InvokeMap } from '../../src/shared/ipc-channels'

/** 一条请求-应答通道的处理体 */
export type Handler<C extends InvokeChannel> = (
  args: InvokeMap[C]['args'],
  event: IpcMainInvokeEvent
) => InvokeMap[C]['return'] | Promise<InvokeMap[C]['return']>

/** 一张路由表：键是契约里的通道名，值是该通道的处理体。缺哪条 tsc 会在挂载处报出来 */
export type HandlerTable = { [C in InvokeChannel]?: Handler<C> }

/** 一条单向通道的处理体 */
export type CastHandler<C extends CastChannel> = (
  args: CastMap[C]['args'],
  event: IpcMainEvent
) => void

export type CastTable = { [C in CastChannel]?: CastHandler<C> }

/** 超过这个时长就记一条。窗口操作这类几十毫秒的通道永远不会触发它 */
const SLOW_MS = 1500

function explain(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** 把一张路由表挂到 ipcMain 上。owner 只用于日志前缀，取控制器名 */
export function mountInvoke(owner: string, table: HandlerTable): void {
  for (const [channel, handler] of Object.entries(table) as Array<[InvokeChannel, Handler<InvokeChannel>]>) {
    if (!handler) continue
    ipcMain.handle(channel, async (event, ...args) => {
      const started = Date.now()
      try {
        return await handler(args as never, event)
      } catch (error) {
        console.error(`[${owner}] ${channel} 失败：`, error)
        throw new Error(explain(error))
      } finally {
        const spent = Date.now() - started
        if (spent > SLOW_MS) console.warn(`[${owner}] ${channel} 耗时 ${spent}ms`)
      }
    })
  }
}

/** 单向通道（最小化/最大化/关闭这类窗口动作）同样走表，理由与请求通道一致 */
export function mountCast(owner: string, table: CastTable): void {
  for (const [channel, handler] of Object.entries(table) as Array<[CastChannel, CastHandler<CastChannel>]>) {
    if (!handler) continue
    ipcMain.on(channel, (event, ...args) => {
      try {
        handler(args as never, event)
      } catch (error) {
        console.error(`[${owner}] ${channel} 失败：`, error)
      }
    })
  }
}
