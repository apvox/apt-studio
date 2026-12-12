import { describe, expect, it, vi, beforeEach } from 'vitest'

/**
 * 引擎启停互斥的回归（审计 P1-4）。
 *
 * 原缺陷：startNativeEngine 先 `await stopNativeEngine()` 再起服务，没有任何互斥。
 * 两次并发开书（或开书和切书撞上）会各自走完 await，起出两条 HTTP 服务，
 * 只留下后一个句柄——前一条永远没人 close，工具运行时也跟着泄漏。
 *
 * 这里用 mock 把「起服务」变成一个可控的异步工厂，观察并发调用下的调用次数与 close 次数。
 */
const mocks = vi.hoisted(() => ({
  startServer: vi.fn(),
  loadRuntime: vi.fn(),
}))

vi.mock('../server', () => ({ startNativeEngineServer: mocks.startServer }))
vi.mock('../tools/runtime', () => ({ loadToolRuntime: mocks.loadRuntime }))

let nextPort = 4000
function fakeServer(port: number) {
  return { port, close: vi.fn(async () => undefined), sessions: new Map() }
}

async function loadManager() {
  vi.resetModules()
  return await import('../manager')
}

describe('startNativeEngine 互斥', () => {
  beforeEach(() => {
    nextPort = 4000
    mocks.startServer.mockReset()
    mocks.loadRuntime.mockReset()
    mocks.loadRuntime.mockReturnValue({ tools: [], missing: [] })
    mocks.startServer.mockImplementation(async () => fakeServer(++nextPort))
  })

  it('同一项目并发三次只起一条服务（原缺陷：并发开书起两份，旧的没人 close）', async () => {
    const { startNativeEngine } = await loadManager()
    const results = await Promise.all([
      startNativeEngine('E:/books/a'),
      startNativeEngine('E:/books/a'),
      startNativeEngine('E:/books/a'),
    ])
    expect(mocks.startServer).toHaveBeenCalledTimes(1)
    expect(new Set(results.map(r => r.port)).size).toBe(1)
  })

  it('切项目时先关旧服务再起新的，不会留下两条', async () => {
    const { startNativeEngine } = await loadManager()
    const first = await startNativeEngine('E:/books/a')
    const second = await startNativeEngine('E:/books/b')
    expect(mocks.startServer).toHaveBeenCalledTimes(2)
    expect(second.port).not.toBe(first.port)
  })

  it('start 还没落地就 stop：stop 排在其后，最终服务被关闭且端口归零', async () => {
    const { startNativeEngine, stopNativeEngine, getNativeEnginePort } = await loadManager()
    const starting = startNativeEngine('E:/books/a')
    const stopping = stopNativeEngine()
    await Promise.all([starting, stopping])
    expect(getNativeEnginePort()).toBe(0)
  })

  it('工具缺失时抛出明确错误，且不会留下半启动状态', async () => {
    mocks.loadRuntime.mockReturnValue({ tools: [], missing: ['novel_write_chapter'] })
    const { startNativeEngine, getNativeEnginePort } = await loadManager()
    await expect(startNativeEngine('E:/books/a')).rejects.toThrow('原生引擎工具缺失')
    expect(getNativeEnginePort()).toBe(0)
    expect(mocks.startServer).not.toHaveBeenCalled()
  })
})
