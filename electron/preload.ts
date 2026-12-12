import { ipcRenderer, contextBridge, webFrame, type IpcRendererEvent } from 'electron'
import { invokeWhitelist, pushWhitelist, castWhitelist } from '../src/shared/ipc-runtime'

/**
 * preload：页面与主进程之间唯一的一道门。
 *
 * 它只做三件事：
 *   ① 白名单校验——页面能碰到的通道不超出 `src/shared/ipc-channels.ts` 的三张契约表；
 *   ② 把 `ipcRenderer` 的四个动词摊平成普通函数（事件对象不外泄，回调只收载荷）；
 *   ③ 挂上窗口级能力：缩放、家目录。
 *
 * 页面永远拿不到 `ipcRenderer`。越界调用在这里拒掉并留一行日志——
 * 这类错如果不留日志，到了界面上只剩"点了没反应"，没法排查。
 */

type Listener = (...args: unknown[]) => void

/** 拒绝越界调用。通道名要打出来：它是排查时唯一能对上号的线索 */
function refuse(kind: string, channel: string): void {
  console.error(`[preload] 未在契约里的${kind}通道：${channel}`)
}

function request(channel: string, args: unknown[]): Promise<unknown> {
  if (!invokeWhitelist.has(channel)) {
    refuse('请求', channel)
    return Promise.reject(new Error(`IPC channel not allowed: ${channel}`))
  }
  return ipcRenderer.invoke(channel, ...args)
}

function subscribe(channel: string, listener: Listener): () => void {
  if (!pushWhitelist.has(channel)) {
    refuse('推送', channel)
    return () => {}
  }
  // 事件对象只在这一层出现：渲染层不需要、也不该看到 sender
  const relay = (_event: IpcRendererEvent, ...args: unknown[]): void => listener(...args)
  ipcRenderer.on(channel, relay)
  return () => ipcRenderer.removeListener(channel, relay)
}

function subscribeOnce(channel: string, listener: Listener): void {
  if (!pushWhitelist.has(channel)) {
    refuse('推送', channel)
    return
  }
  ipcRenderer.once(channel, (_event, ...args: unknown[]) => listener(...args))
}

function post(channel: string, args: unknown[]): void {
  if (!castWhitelist.has(channel)) {
    refuse('发送', channel)
    return
  }
  ipcRenderer.send(channel, ...args)
}

/** 渲染层能用到的全部窗口级能力。形状与 `src/services/ipc-client.ts` 的 HostBridge 对应。 */
const api = {
  invoke: (channel: string, ...args: unknown[]): Promise<unknown> => request(channel, args),
  on: subscribe,
  once: subscribeOnce,
  send: (channel: string, ...args: unknown[]): void => post(channel, args),

  zoom: {
    setLevel: (level: number): void => webFrame.setZoomLevel(level),
    setFactor: (factor: number): void => webFrame.setZoomFactor(factor),
    getLevel: (): number => webFrame.getZoomLevel(),
  },

  /**
   * 用户主目录，正斜杠风格。
   * 这是本机环境事实而不是通道：读它不需要主进程配合，同步取一次就够。
   */
  homeDir: (process.env.USERPROFILE || process.env.HOME || '').replace(/\\/g, '/'),
}

contextBridge.exposeInMainWorld('wuqiaoHost', api)
