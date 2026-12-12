/**
 * 引擎里那些「很小但很关键」的判定，集中在这里，便于直接测。
 *
 * 抽出来的两个原因：
 *  · agent-session.ts 一 import 就会拉起 pi-agent-core / providers / skills，
 *    测试要连整个运行时一起摸；这些函数是纯的，单独一个文件就能钉住规则。
 *  · 规则要能"一句话说清"，写在这里的注释比埋在 900 行类里更容易被读到。
 */

/** 等作者回执的上限（提问卡 / 权限卡），语义见 agent-session 里的说明。 */
export const REPLY_TIMEOUT_MS = 10 * 60_000

/**
 * 会话内切模型要不要换 resolved（含密钥）。
 *
 * 只比 id+baseUrl 会漏掉「同一端点换了 API key」：密钥是 `getApiKey()` 从
 * `resolved` 读的，不刷新就会一直拿旧 key 打上游，401 到重启为止（审计 P1-3）。
 */
export function modelNeedsSwap(
  prev: { model: { id: string; baseUrl?: string }; apiKey?: string },
  next: { model: { id: string; baseUrl?: string }; apiKey?: string },
): boolean {
  return prev.model.id !== next.model.id
    || prev.model.baseUrl !== next.model.baseUrl
    || prev.apiKey !== next.apiKey
}

/**
 * 现在能不能压缩会话。
 *
 * 压缩会整段替换 `state.messages`；和正在跑的一轮（工具结果还没回填）交错，
 * 摘要与现场会被拆开，落盘/下一轮上下文都错位（审计 P1-2）。
 * `busy` 覆盖 agent_start 之后，`turnActive` 覆盖「send() 已进入、事件还没到」的窗口期——
 * 只看 busy 会漏掉后者。
 */
export function canSummarizeNow(busy: boolean, turnActive: boolean): { ok: boolean; error?: string } {
  if (busy || turnActive) return { ok: false, error: '这一轮还在跑，等它结束再压缩' }
  return { ok: true }
}

/**
 * 把「这条 /message 的客户端断开」接到「中止本轮」上，返回「请求正常结束」的标记函数。
 *
 * 为什么必须接：`send()` 要等整轮跑完才返回，而渲染层可能在这一轮中途掉线
 * （窗口关闭、切书、SSE 重连）。以前服务端察觉不到，会继续替一个没人接的请求
 * 跑完整轮工具调用——空烧模型和磁盘（审计 P1-5）。
 *
 * 为什么不是 `res.on('close')`：响应写完后 res 也会 close，容易把「正常结束」
 * 误判成「掉线」。放在这里而不是 server.ts，是为了能脱离 electron 直接测。
 */
export function abortTurnOnDisconnect(
  req: { on: (event: 'close', listener: () => void) => unknown; off: (event: 'close', listener: () => void) => unknown },
  abort: () => void,
): () => void {
  let finished = false
  const onClose = (): void => {
    if (!finished) abort()
  }
  req.on('close', onClose)
  return () => {
    finished = true
    req.off('close', onClose)
  }
}

export interface ReplyHandle<T> {
  promise: Promise<T>
  /** 作者/渲染层给了回执 */
  resolve: (value: T) => void
  /** 收尾（中止、会话销毁）：按失败落地 */
  reject: (reason: string) => void
}

/**
 * 一个带超时的「等回执」槽位。
 *
 * 为什么需要它：提问卡和权限卡都在等渲染层通过本地 HTTP 发回来的答复。
 * 窗口关掉、SSE 断线、渲染进程崩掉，答复就到不了；没有超时的话 Promise 永不 settle，
 * 这一轮不结束 → busy 不回落 → 之后每条消息都被「上一轮还没结束」挡死，
 * 只能重启引擎解套（审计 P1-1）。
 *
 * 为什么超时回调可以先返回值：权限卡超时的语义是「按拒绝收尾」，
 * 回调返回 `'reject'` 就直接 resolve；提问卡超时只删 pending，回调返回 void，
 * 随后按失败落地（那条轮次本来就该以"没答"结束）。
 */
export function createReplyHandle<T>(
  timeoutMs: number,
  timeoutReason: string,
  onTimeout?: () => T | void,
): ReplyHandle<T> {
  let done = false
  let resolveFn: (value: T) => void = () => undefined
  let rejectFn: (error: Error) => void = () => undefined
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve
    rejectFn = reject
  })
  const timer = setTimeout(() => {
    if (done) return
    const fallback = onTimeout?.()
    // 回调可能已经通过 handle.resolve 收尾
    if (done) return
    done = true
    if (fallback !== undefined) resolveFn(fallback as T)
    else rejectFn(new Error(timeoutReason))
  }, timeoutMs)
  // 只负责解锁这一轮，不该让主进程因为一张没人答的卡而退不出去
  ;(timer as unknown as { unref?: () => void }).unref?.()

  const settle = (fn: () => void): void => {
    if (done) return
    done = true
    clearTimeout(timer)
    fn()
  }

  return {
    promise,
    resolve: (value) => settle(() => resolveFn(value)),
    reject: (reason) => settle(() => rejectFn(new Error(reason))),
  }
}
