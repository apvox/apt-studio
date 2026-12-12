/**
 * wuqiao-client — WuQiao 大翻新：renderer 对接 wuqiao serve 的 API 客户端
 *
 * 封装：会话管理（建/列/删）、发消息（含工具调用）、SSE 事件流。
 * 通过 host.invoke('wuqiao:get-port') 获取当前项目 serve 端口。
 */

import { host } from './ipc-client'

// ===== 鉴权 =====
/* 引擎 HTTP 监听 127.0.0.1，同机任何进程都能连；主进程会校验 x-agent-token。
 * token 从 preload 拿一次后缓存——不做缓存的话每条消息都会多一次 IPC。 */
let engineTokenPromise: Promise<string> | null = null

function getEngineToken(): Promise<string> {
  if (!engineTokenPromise) {
    engineTokenPromise = host.invoke('wuqiao:get-token')
      .then((token: unknown) => String(token || ''))
      .catch(() => '')
  }
  return engineTokenPromise
}

async function authHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const token = await getEngineToken()
  return { ...(extra || {}), ...(token ? { 'x-agent-token': token } : {}) }
}

/** 给 agent-store 里那几处直接 fetch 的回复端点用 */
export const getEngineAuthHeaders = authHeaders

// ===== 基础请求 =====
async function api(method: string, path: string, body?: unknown): Promise<any> {
  const port = await getPort()
  if (!port) throw new Error('wuqiao serve 未启动')
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: await authHeaders(body ? { 'Content-Type': 'application/json' } : undefined),
    body: body ? JSON.stringify(body) : undefined,
    /* 本地进程也会僵死（wuqiao.exe 还活着、但事件循环卡住）。
     *   没有 signal 时这个 await 永远不 settle → 整个界面的动作线程跟着卡。
     *   这里都是**管理类**请求（建会话/发消息/取状态），真正的长任务是 SSE 事件流，
     *   不经过这个函数。所以 30s 是安全的上限。 */
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`wuqiao API ${res.status}: ${err.slice(0, 200)}`)
  }
  return res.json()
}

export function getServePort(): Promise<number> {
  return getPort()
}

/** 「这个会话在引擎里已经不存在」——引擎重启 / 会话被清理都会出现，可自动恢复。 */
export const SESSION_GONE_CODE = 'SESSION_GONE'

function sessionGoneError(): Error {
  const error = new Error('对话会话已失效（引擎重启后旧会话不可用）') as Error & { code?: string }
  error.code = SESSION_GONE_CODE
  return error
}

export function isSessionGone(error: unknown): boolean {
  return !!error && (error as { code?: string }).code === SESSION_GONE_CODE
}

function getPort(): Promise<number> {
  // 引擎没起来时主进程回 0：调用方据此走"先起引擎"的分支，不再靠异常判断
  return host.invoke('wuqiao:get-port').catch(() => 0)
}

// ===== 会话 =====
export async function createSession(agent = 'wuqiao', title?: string): Promise<string> {
  const s = await api('POST', '/session', { agent, title })
  return s.id
}

/* 「同一个对话里不许丢上下文」的**根治点** —— 中止 + 等空闲，而不是扔会话。
 *
 * 背景（用户报的现场）：说「写第三章」→ 插话一句 → 它开始写第 11 章。
 * 链条是：`cancelGeneration()` 只 abort 了**本地那条流**，服务端可能还在跑 →
 *   旧代码因此写着「停止后会话可能仍 busy」→
 *   **为了绕开"可能仍 busy"，下一句干脆把 `wuqiaoSessionId` 清掉，重建一个空会话。**
 *   会话一扔，历史就没了 —— 模型只能自己翻目录找线索，于是写第 11 章。
 *
 * 原生引擎本身提供了正确的接口：
 *     POST /session/{id}/abort   → 200 boolean（"Aborted session"）
 *     GET  /session/status       → { [sessionID]: { type: "idle" | … } }
 *   → 所以能做到：**告诉服务端停 → 等它真的空闲 → 继续用同一个会话**。
 *     历史一直连续，**零丢失**，根本不需要重建。
 */

/**
 * 让 wuqiao **服务端**中止某个会话正在跑的这轮。
 *
 * 刻意**不抛错**：中止是"尽力而为"的操作 —— 会话可能本来就已经结束了（404/400），
 *   那也算成功。调用方不该因为"停一个已经停了的东西"而整条流程失败。
 * @returns 服务端是否接受了中止（false = 没停成，调用方需自行决定要不要退到重建会话）
 */
export async function abortSession(sessionId: string): Promise<boolean> {
  try {
    await api('POST', `/session/${sessionId}/abort`)
    return true
  } catch (e) {
    console.warn('[wuqiao] abort 会话失败（不影响后续，可能本来就已结束）:', e)
    return false
  }
}

/** 查所有会话的状态（sessionID → { type: 'idle' | … }） */
export async function getSessionStatus(): Promise<Record<string, { type?: string }>> {
  try {
    const r = await api('GET', '/session/status')
    return (r && typeof r === 'object') ? r : {}
  } catch {
    return {}
  }
}

/**
 * 等某个会话变成空闲。
 *
 * 为什么值得等：等到了就能**继续用同一个会话**，上下文一个字都不丢。
 *   重建会话是最后手段（那时只能靠 `buildContextRecap` 补，一定不如原样保留）。
 * @returns true = 已空闲（可以继续用这个会话）；false = 超时（调用方应考虑重建）
 */
export async function waitForSessionIdle(sessionId: string, timeoutMs = 10_000, intervalMs = 250): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const all = await getSessionStatus()
    const st = all?.[sessionId]
    // 查不到这个会话：可能是状态表里没有它（已结束/未登记）—— 当作空闲，继续用它更安全
    if (!st) return true
    if (st.type === 'idle') return true
    if (Date.now() >= deadline) return false
    await new Promise(r => setTimeout(r, intervalMs))
  }
}

/**
 * 投递模式（插话 / 排队）—— wuqiao 的 V2 接口。
 *
 * **当前没有调用方，故意留在这里当资料，别删也别用。**
 *
 * 留它的原因：当时为了做"插话"功能，把 wuqiao.exe 里的路由表挖出来、又真发了请求，
 * 摸清楚了这套 API 的完整形状。结论是**这条链路在当前版本跑不起来**（详见
 * agent-store.ts 里 deliverWhileBusy 顶部那段实测记录：不带 model 直接 403 FreeTierError；
 * 用 /api/session/{id}/model + {model:{id,providerID}} 设上模型后变成什么都不跑）。
 * 插话最终改用「停掉当前轮 + 立刻重发」实现，走的是已验证的 V1 链路。
 *
 * 所以下面这些事实留着——将来 wuqiao 把 V2 修好了，从这里接着做比重新挖一遍划算：
 *
 *   · `POST /api/session/{id}/prompt`，body `{ prompt: { text }, delivery }`
 *     —— schema 是 `{id, prompt, delivery, resume}`，**注意没有 model 字段**，
 *        这正是不设模型时它会回退到 wuqiao 自己的免费额度 provider 的原因
 *   · `delivery` 只接受 `"steer"` / `"queue"`（别的值 400 `Expected "steer" | "queue"`）
 *   · 不传 delivery 时**默认 steer**
 *   · 会话忙时照收，返回 200（不是 409）—— 所以"一话对一话"从来不是 wuqiao 的限制，
 *     是 WuQiao 自己的 roundInFlight 锁造成的
 *   · 返回 `{ data: { admittedSeq, id, sessionID, prompt, delivery, timeCreated } }`
 *     是"已受理"回执，不是"已完成"
 *   · 配套：`POST /api/session/{id}/model`，body `{model:{id,providerID}}` → **204**（不是 200）
 *   · V2 走的是另一套事件命名空间（`session.next.prompt.admitted` / `session.next.step.started`
 *     / `session.next.step.failed`），和 WuQiao 一直用的 `message.updated` / `message.part.delta`
 *     不是同一条管线
 */
export type DeliveryMode = 'queue' | 'steer'

export interface AdmittedPrompt {
  admittedSeq: number
  id: string
  sessionID: string
  delivery: DeliveryMode
}

// 全局审计复核：按大小写敏感 + 单词边界全仓搜过（src/、electron/、scripts/、
//   resources-extra/），确认**仍然零调用方**。按上面那段注释的意图**保留** ——
//   这是「已知死、故意留作资料」，不是漏删，下一轮审计不必再报一遍。
/** @unused 见上面注释——wuqiao V2 链路当前跑不起来，插话改用「停轮重发」实现 */
export async function promptWithDelivery(
  sessionId: string,
  text: string,
  delivery: DeliveryMode,
): Promise<AdmittedPrompt> {
  const port = await getPort()
  if (!port) throw new Error('wuqiao serve 未启动')
  const res = await fetch(`http://127.0.0.1:${port}/api/session/${sessionId}/prompt`, {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ prompt: { text }, delivery }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) {
    const err = await res.text()
    // 429/409 之类照实往上抛——调用方要能把失败原因显示给用户，别静默吞掉
    throw new Error(`投递失败 HTTP ${res.status}：${err.slice(0, 200)}`)
  }
  const j = await res.json()
  const d = j?.data ?? j
  return {
    admittedSeq: Number(d?.admittedSeq) || 0,
    id: String(d?.id || ''),
    sessionID: String(d?.sessionID || sessionId),
    delivery: (d?.delivery === 'queue' ? 'queue' : 'steer') as DeliveryMode,
  }
}

// 删掉 listSessions：全仓零调用。会话由 WuQiao 自己映射到 conv.id，
//   不需要反向列 wuqiao 的 session 列表。留着就是个"看着像有 API 其实没人用"的接口。

export async function deleteSession(sessionId: string): Promise<void> {
  await api('DELETE', `/session/${sessionId}`)
}

/**
 * 触发上下文压缩（对话到上下文上限后自动压缩总结）。
 *
 * wuqiao 的接口（从它的 client 定义里读出来的）：
 *   POST /session/{sessionID}/summarize
 *   body: { providerID, modelID, auto }
 *
 * `auto` 是**客户端告诉服务端"这次是自动触发的，不是用户点的"**——
 * 服务端可能据此走不同的提示词或跳过确认。
 *
 * WuQiao 必须自己做压缩：只**识别** wuqiao 自己做的压缩不够
 * （store 里看到 message.updated 带 compaction 标记就把活动行改成"正在压缩上下文"），
 * 但从来**不主动触发**。所以"到阈值自动压缩"这件事在 WuQiao 这边是缺的。
 *
 * 用户的原话："封顶之后会直接开始上下文压缩总结的功能这个你也做"。
 *
 * @returns 成功/失败。失败要如实上报——静默失败会让用户以为压缩了、
 *          实际下一轮直接撞上下文上限报错。
 */
export async function summarizeSession(
  sessionId: string,
  model?: { providerID: string; modelID: string },
): Promise<{ success: boolean; error?: string }> {
  const port = await getPort()
  if (!port) return { success: false, error: 'wuqiao serve 未启动' }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/summarize`, {
      method: 'POST',
      headers: await authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        ...(model ? { providerID: model.providerID, modelID: model.modelID } : {}),
        auto: true,
      }),
      // 压缩要跑一次模型（总结整段对话），给足时间
      signal: AbortSignal.timeout(180_000),
    })
    if (!res.ok) {
      const err = await res.text()
      return { success: false, error: `HTTP ${res.status}：${err.slice(0, 200)}` }
    }
    return { success: true }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * 设置会话级权限策略（权限三档的落地接口）。
 *
 * 实测确认过的事实（不是从文档推的）：
 *   · `PATCH /session/{id}` body `{permission: [...]}` → **200**，字段真的写进会话（GET 读回来验证过）
 *   · 它是 **merge 不是 replace**（源码里是 `_m.merge(existing, payload)`）——旧规则会留着
 *   · 但**后设的规则赢**：先设 `{"*":"allow"}` 再设 `{bash:"deny"}` → 金丝雀文件确实没写成
 *   · 所以调用方必须把目标档的**完整规则表**发过来（见 permission-presets.ts）
 *
 * 这就是"选一次完全权限，之后不用每次手动授权"的实现路径。
 * 不设的话会话没有 permission 字段，走 wuqiao 的默认策略。
 */
export async function setSessionPermission(
  sessionId: string,
  permission: Array<{ permission: string; action: 'allow' | 'ask' | 'deny'; pattern: string }>,
): Promise<{ success: boolean; error?: string }> {
  const port = await getPort()
  if (!port) return { success: false, error: 'wuqiao serve 未启动' }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/session/${sessionId}`, {
      method: 'PATCH',
      headers: await authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ permission }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) {
      const err = await res.text()
      return { success: false, error: `HTTP ${res.status}：${err.slice(0, 160)}` }
    }
    return { success: true }
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// ===== 消息 =====
/**
 * 出站附件 —— 按原生引擎 `/session/{id}/message` 的 parts 协议：
 *
 * ```ts
 * export type FilePartInput = {
 *   id?: string; type: "file"; mime: string;
 *   filename?: string; url: string; source?: FilePartSource;
 * }
 * // body 的 parts 是：
 * //   Array<TextPartInput | FilePartInput | AgentPartInput | SubtaskPartInput>
 * ```
 *
 * **`url` 收 `data:` URL** —— `source` 那个字段是"代码引用"（`{type:'file', path}` /
 * symbol），**和上传附件是两件事**，不要混。而 `mime` 和 `url` 是配套的：
 * 一个 data URL 必须靠 mime 才能解释，所以两个都要给。
 */
export interface OutgoingAttachment {
  /** 如 image/png */
  mime: string
  /** 文件名（可省，但给了模型更容易理解） */
  filename?: string
  /** `data:<mime>;base64,<...>` */
  url: string
}

/** 发消息（阻塞到该轮完成——返回消息对象含 parts；signal 用于取消；model 覆盖模型——wuqiao server API 官方支持对象格式 { providerID, modelID }） */
export async function sendMessage(sessionId: string, text: string, signal?: AbortSignal, model?: { providerID: string; modelID: string; variant?: string }, attachments?: OutgoingAttachment[]): Promise<any> {
  const port = await getPort()
  if (!port) throw new Error('wuqiao serve 未启动')
  // 长任务超时设为 30 分钟：
  //   原 120s 固定超时会打断挂机写章/长任务——同步固定超时是长任务失败的已知原因
  //   30 分钟仍无响应才算真卡死（serve 僵死）；正常长任务（写章/连写）远小于此
  const timeoutCtrl = new AbortController()
  const timer = setTimeout(() => timeoutCtrl.abort(), 1800_000)
  const onOuterAbort = () => timeoutCtrl.abort()
  // 先查已 aborted 再挂监听：addEventListener 不会补发已经发生过的 abort，
  //   所以「进入函数前 signal 就已经 aborted」时 onOuterAbort 永不触发，
  //   POST 会一路跑满 30 分钟——用户点了停止却什么都没发生。
  if (signal?.aborted) timeoutCtrl.abort()
  else signal?.addEventListener('abort', onOuterAbort)
  let res: Response
  try {
    /* 组装 parts —— 附件走 `FilePartInput`。
     * 文本为空时**不放空的 text part**：只含附件的记录是合法形态
     *   （记录会在文本旁同时显示非零的图片与普通文件数量，**仅含附件的记录也显示这些数量**）。
     *   塞一个 `{type:'text', text:''}` 进去是给引擎送空话。
     * 顺序：文本在前、附件在后 —— 和用户"写一句话再附张图"的直觉一致。 */
    const parts: Array<Record<string, unknown>> = []
    if (text) parts.push({ type: 'text', text })
    for (const a of attachments || []) {
      parts.push({ type: 'file', mime: a.mime, ...(a.filename ? { filename: a.filename } : {}), url: a.url })
    }
    // parts 全空（没文本没附件）→ 退回一个空文本，保持原有行为不变
    if (parts.length === 0) parts.push({ type: 'text', text: '' })
    res = await fetch(`http://127.0.0.1:${port}/session/${sessionId}/message`, {
      method: 'POST',
      headers: await authHeaders({ 'Content-Type': 'application/json' }),
      // agent 必须显式带上：会话创建时的 agent 只决定初始 prompt/temperature，
      //   这一轮**实际用哪套工具**由请求里的 agent 决定。不写就退回内置 build ——
      //   而 novel_* 工具只在 wuqiao 下可见。实测（wuqiao.log 13:58）：
      //   build 跑 GPT 时去 grep 找 novel_write_chapter、翻 ~/.config/wuqiao，
      //   最后用 edit 把正文写到了桌面 .md，19 轮花掉 1.2 元。
      body: JSON.stringify({ parts, agent: 'wuqiao', ...(model ? { model } : {}) }),
      signal: timeoutCtrl.signal,
    })
  } catch (e) {
    if (timeoutCtrl.signal.aborted && !signal?.aborted) throw new Error('等待回复超时（30分钟）——wuqiao serve 可能卡死，请检查引擎状态或重试')
    throw e
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onOuterAbort)
  }
  if (!res.ok) {
    const err = await res.text()
    // 500 友好化：新装用户没配模型时 wuqiao message API 返回 500 UnknownError
    //   （wuqiao.json 无 provider——裸错用户看不懂）——提示配置而非抛原始错误
    if (res.status === 500 && /UnknownError|Unexpected server error/.test(err)) {
      throw new Error('模型未配置或配置无效（wuqiao 500——请在设置中配置 AI 模型后重试）')
    }
    // 会话失效友好化：serve 重启/引擎更新后旧 session 不存在（404）——提示新建对话而非裸错
    //   引擎自己的 404 正文是「会话不存在：ses_native_…」，原来只匹配英文，
    //     中文那条落进下面兜底分支，界面显示一串 JSON。现在两边都认，
    //     并且打上 code，让 agent-store 能**自动续上新会话重发**（而不是永远失效）。
    if (res.status === 404 && /session|not found|no such|会话不存在/i.test(err)) {
      throw sessionGoneError()
    }
    throw new Error(`wuqiao API ${res.status}: ${err.slice(0, 200)}`)
  }
  return res.json()
}

// ===== 事件流（SSE） =====
/**
 * 订阅 wuqiao /event 流（SSE——全局事件流，按 sessionID 过滤）。
 * 修复：连接失败/中断自动重连（2s）——重启后 serve 未就绪时首次发消息不再丢流式
 *  （原实现 catch 直接返回——整个会话无 delta 事件，只有 POST 兜底完整内容="非流式"；重试才恢复）
 * 取消：cancel 立即生效（连接建立前取消 → 直接不建；建立后取消 → 立即 abort）。
 */
export function subscribeEvents(onEvent: (ev: any) => void): () => void {
  let controller: AbortController | null = null
  let cancelled = false
  let port = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  // 指数退避重连（wuqiao PR #33646 客户端标准）：500ms base → 30s cap，±25% jitter
  //   （原 2s 固定——serve 恢复慢时 tight reconnect loop 打爆 serve；指数退避防重连风暴）
  let retryDelay = 500
  const scheduleRetry = () => {
    if (cancelled) return
    const jitter = retryDelay * (0.75 + Math.random() * 0.5)
    retryTimer = setTimeout(() => { retryTimer = null; connect() }, jitter)
    retryDelay = Math.min(retryDelay * 2, 30000)
  }
  // 收到任何事件 → 重置退避（健康流永不升级延迟——PR #33646 同款）
  const handleEvent = (ev: any) => { retryDelay = 500; onEvent(ev) }

  const connect = async () => {
    if (cancelled) return
    try {
      port = await getPort()
      if (cancelled) return
      /* 端口还没起来（引擎正在启动）不能直接 return —— 那样这个订阅就**永久死了**：
       *   没有重连，之后所有事件都收不到，只剩 POST 兜底（界面表现为「不流式」）。
       *   交给退避重连，引擎起来的那一刻自然接上。 */
      if (!port) { scheduleRetry(); return }
      controller = new AbortController()
      if (cancelled) { controller.abort(); return }
      const res = await fetch(`http://127.0.0.1:${port}/event`, {
        headers: await authHeaders(),
        signal: controller.signal,
      })
      if (!res.ok || !res.body) { scheduleRetry(); return }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      // eslint-disable-next-line no-constant-condition -- 流式读取循环（故意恒真）
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (cancelled) { controller.abort(); return }
        buf += decoder.decode(value, { stream: true })
        // V61: 标准 SSE 解析（wuqiao /event 是 data: {...} 格式——不是裸 JSON 行）
        const lines = buf.split('\n')
        buf = lines.pop() || ''
        for (const line of lines) {
          const trimmed = line.trim()
          if (trimmed.startsWith('data:')) {
            const payload = trimmed.slice(5).trim()
            if (payload && payload !== '[DONE]') {
              try { handleEvent(JSON.parse(payload)) } catch { /* 跳过坏行 */ }
            }
          }
        }
      }
    } catch { /* 连接中断 */ }
    scheduleRetry()  // 流正常结束/异常中断 → 重连（serve 重启场景）
  }

  connect()
  return () => {
    cancelled = true
    if (retryTimer) clearTimeout(retryTimer)
    controller?.abort()
  }
}
