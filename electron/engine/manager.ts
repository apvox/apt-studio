/**
 * 原生引擎生命周期。
 *
 * 同一时间只服务一个项目（与现有 wuqiao serve 的行为一致）：
 * 切书时先关旧服务再起新服务。工具运行时按项目加载一次，启动成本主要在
 * 24 个 CJS 工具的 require + novel-core 初始化（实测 ~460ms）。
 *
 * 所有启停都走**一条 Promise 链**（见 `serialize`）：引擎是单例资源，
 * start/stop 交错会留下一条没人 close 的 HTTP 服务 + 一套挂着工具运行时的堆
 * 审计 P1-4）。用链而不是布尔锁：等待者不用自旋，天然 FIFO，
 * 也不会出现"锁标志忘了复位"这种更坏的死锁。
 */
import { startNativeEngineServer, type NativeEngineServer } from './server'
import { loadToolRuntime } from './tools/runtime'

let current: NativeEngineServer | null = null
let currentProjectPath = ''
let lifecycle: Promise<unknown> = Promise.resolve()

/** 把一次启停排到链尾；前一步失败也继续排（否则一次失败会把整条链卡死） */
function serialize<T>(fn: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(fn, fn)
  lifecycle = run.then(() => undefined, () => undefined)
  return run
}

export function startNativeEngine(projectPath: string): Promise<{ port: number }> {
  return serialize(async () => {
    /* 排队期间可能已被同一项目的另一次 start 拉起来了：直接复用，
       不重复起服务（并发开书时不会起两份工具运行时）。 */
    if (current && currentProjectPath === projectPath) return { port: current.port }
    if (current) {
      /* 直接 close 而不是 await stopNativeEngine()：后者会再排到链尾，
         在链内 await 它是自等（活锁）。 */
      const previous = current
      current = null
      currentProjectPath = ''
      await previous.close()
    }
    const runtime = loadToolRuntime(projectPath)
    if (runtime.missing.length) {
      throw new Error(`原生引擎工具缺失：${runtime.missing.join('、')}`)
    }
    const server = await startNativeEngineServer(projectPath, runtime)
    current = server
    currentProjectPath = projectPath
    return { port: server.port }
  })
}

export function getNativeEnginePort(): number {
  return current?.port || 0
}

export function stopNativeEngine(): Promise<void> {
  return serialize(async () => {
    if (!current) return
    const server = current
    current = null
    currentProjectPath = ''
    await server.close()
  })
}
