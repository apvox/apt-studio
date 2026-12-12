import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import {
  REPLY_TIMEOUT_MS,
  abortTurnOnDisconnect,
  canSummarizeNow,
  createReplyHandle,
  modelNeedsSwap,
} from '../session-guards'

/**
 * P1 引擎侧三件事的回归：
 *  · 回执超时（提问卡/权限卡）——原缺陷是窗口关掉后 Promise 永不 settle，一轮永远卡住；
 *  · 压缩忙闲校验——原缺陷是 summarize 可以和进行中的轮次交错改 messages；
 *  · 换模型必须比 apiKey——原缺陷是同一端点换 key 后一直用旧密钥。
 */
describe('modelNeedsSwap', () => {
  const prev = { model: { id: 'deepseek-chat', baseUrl: 'https://a.example' }, apiKey: 'sk-old' }

  it('同一端点换了 API key 必须换 resolved（原缺陷：只比 id+baseUrl，旧 key 一直用下去）', () => {
    expect(modelNeedsSwap(prev, { ...prev, apiKey: 'sk-new' })).toBe(true)
  })

  it('id / baseUrl / key 全一样时不必换', () => {
    expect(modelNeedsSwap(prev, { model: { ...prev.model }, apiKey: prev.apiKey })).toBe(false)
  })

  it('换模型或换端点仍然要换', () => {
    expect(modelNeedsSwap(prev, { model: { id: 'gpt-5', baseUrl: prev.model.baseUrl }, apiKey: prev.apiKey })).toBe(true)
    expect(modelNeedsSwap(prev, { model: { id: prev.model.id, baseUrl: 'https://b.example' }, apiKey: prev.apiKey })).toBe(true)
  })

  it('两边都没有 key 时不算变化（本地模型）', () => {
    expect(modelNeedsSwap({ model: { id: 'x' } }, { model: { id: 'x' } })).toBe(false)
  })
})

describe('canSummarizeNow', () => {
  it('空闲才允许压缩', () => {
    expect(canSummarizeNow(false, false)).toEqual({ ok: true })
  })

  it('busy 或「send 已进入但事件还没到」都要拒绝（原缺陷：压缩与进行中的轮次交错）', () => {
    expect(canSummarizeNow(true, false).ok).toBe(false)
    expect(canSummarizeNow(false, true).ok).toBe(false)
    expect(canSummarizeNow(false, true).error).toContain('还在跑')
  })
})

describe('createReplyHandle', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('超时按失败收尾：不会再出现「一轮永远等回执」', async () => {
    const handle = createReplyHandle<string[][]>(REPLY_TIMEOUT_MS, '作者 10 分钟没有回应这张提问卡，已按未回答收尾')
    const caught = handle.promise.catch((e: unknown) => e) as Promise<Error>
    vi.advanceTimersByTime(REPLY_TIMEOUT_MS)
    const error = await caught
    expect(error.message).toContain('10 分钟')
  })

  it('超时前收到回执，定时器不再生效', async () => {
    const handle = createReplyHandle<string[][]>(REPLY_TIMEOUT_MS, 'timeout')
    const done = handle.promise
    handle.resolve([['答了']])
    vi.advanceTimersByTime(REPLY_TIMEOUT_MS)
    await expect(done).resolves.toEqual([['答了']])
  })

  it('onTimeout 返回兜底值就直接用它（权限卡语义：超时=拒绝，不放行）', async () => {
    const settled: string[] = []
    const handle = createReplyHandle<'once' | 'always' | 'reject'>(
      REPLY_TIMEOUT_MS,
      'timeout',
      () => { settled.push('onTimeout'); return 'reject' },
    )
    const done = handle.promise
    vi.advanceTimersByTime(REPLY_TIMEOUT_MS)
    await expect(done).resolves.toBe('reject')
    expect(settled).toEqual(['onTimeout'])
  })

  it('onTimeout 只做清理、不返回值时按失败落地', async () => {
    let cleaned = false
    const handle = createReplyHandle<string[][]>(REPLY_TIMEOUT_MS, '作者没回应', () => { cleaned = true })
    const caught = handle.promise.catch((e: unknown) => e) as Promise<Error>
    vi.advanceTimersByTime(REPLY_TIMEOUT_MS)
    const error = await caught
    expect(cleaned).toBe(true)
    expect(error.message).toContain('作者没回应')
  })

  it('重复 resolve / reject 只生效一次', async () => {
    const handle = createReplyHandle<number>(REPLY_TIMEOUT_MS, 'timeout')
    handle.resolve(1)
    handle.reject('late')
    await expect(handle.promise).resolves.toBe(1)
  })
})

describe('abortTurnOnDisconnect', () => {
  function fakeReq() {
    const emitter = new EventEmitter()
    return emitter as unknown as Parameters<typeof abortTurnOnDisconnect>[0]
  }

  it('请求中途断开就中止本轮（原缺陷：掉线后服务端把整轮跑完）', () => {
    const req = fakeReq()
    const abort = vi.fn()
    abortTurnOnDisconnect(req, abort)
    ;(req as unknown as EventEmitter).emit('close')
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('正常结束后再 close 不触发中止', () => {
    const req = fakeReq()
    const abort = vi.fn()
    const finish = abortTurnOnDisconnect(req, abort)
    finish()
    ;(req as unknown as EventEmitter).emit('close')
    expect(abort).not.toHaveBeenCalled()
  })
})
