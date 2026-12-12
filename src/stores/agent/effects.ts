import { host } from '../../services/ipc-client'
import {
  createSession as engineCreateSession,
  deleteSession as engineDeleteSession,
  getServePort as enginePort,
  getEngineAuthHeaders as engineAuthHeaders,
  setSessionPermission as engineSetPermission,
  summarizeSession as engineSummarize,
  abortSession as engineAbort,
  waitForSessionIdle as engineWaitIdle,
  sendMessage as engineSendMessage,
  subscribeEvents as engineSubscribe,
  isSessionGone,
} from '../../services/wuqiao-client'
import {
  logLLMCall,
  deleteLLMCallsByConversation,
  clearAllLLMCalls,
} from '../../services/stats-service'
import { registerBuiltinTools } from '../../services/agent/tools'
import { skillRegistry } from '../../services/agent/skill-registry'
import { toOutgoing, type Attachment } from '../../components/panels/agent/attachment'
import type { PermissionMode } from '../../components/panels/agent/permission-presets'
import { getPreset } from '../../components/panels/agent/permission-presets'
import { getAssistantName } from '../assistant-store'
import type { OutgoingAttachment } from '../../services/wuqiao-client'

/**
 * 副作用层。
 *
 * 状态层的动作与轮次编排只切状态、返回结果；凡是要碰 localStorage、主进程 IPC、
 * 引擎 HTTP、记账数据库的，都从这里走。这样纯规则模块可以在没有桥的环境里推理，
 * 副作用也只有一处收口，换实现不用翻动作代码。
 */

// ===== 工具注册 =====

/** 内置工具与 Skill 只装载一次；Skill 加载失败只告警，不挡对话 */
export function bootstrapTools(): void {
  registerBuiltinTools()
  skillRegistry.loadAll().catch(e => console.warn('[Agent] Skill 加载失败:', e))
}

/**
 * 换书后重装技能（内置 + 用户级 + 新的项目级）。
 *
 * 为什么不能只靠上面的 bootstrapTools：它被 `toolsInitialized` 的单次守卫驱动，
 * 切到第二本书时表里还是第一本书的 `project` 技能审计 P1-3）——
 * `/` 命令和工具清单会指错书。`loadAll()` 内部会 reset 重建并重新 registerTools，
 * 调用方不需要碰 toolsInitialized。
 */
export async function reloadProjectSkills(): Promise<void> {
  await skillRegistry.loadAll()
}

// ===== 当前书指针 =====

/** 取出建书时延后登记的书路径并写指针文件；没有待写的就什么都不做 */
export async function applyPendingCurrentBook(): Promise<void> {
  const { consumePendingBookPath, persistCurrentBookPointer } = await import('../project-store')
  const pendingPath = consumePendingBookPath()
  if (!pendingPath) return
  const ok = await persistCurrentBookPointer(pendingPath)
  if (!ok) console.error('[Agent] 当前书切换失败 —— 后续工具可能仍指向上一本书：' + pendingPath)
}

// ===== 引擎会话 =====

export interface ServeBoot {
  port: number
}

/** 确保 serve 在跑；没起来就按项目目录（或书库目录兜底）拉起 */
export async function ensureServe(projectPath: string): Promise<ServeBoot> {
  let port = await enginePort()
  if (port) return { port }

  let dir = projectPath
  if (!dir) {
    try { dir = (await host.invoke('wuqiao:get-books-dir')) || '' } catch { dir = '' }
  }
  if (!dir) throw new Error('未打开项目，且无法确定书库目录')

  const started = await host.invoke('wuqiao:start', dir)
  if (!started.ok) {
    throw new Error(`${getAssistantName()}引擎启动失败：主进程回 ok=false${started.port ? `，端口 ${started.port}` : ''}`)
  }
  port = started.port ?? port
  return { port }
}

export function createEngineSession(title?: string): Promise<string> {
  return engineCreateSession('wuqiao', title || undefined)
}

export function applyEnginePermission(sessionId: string, mode: PermissionMode): Promise<{ success: boolean; error?: string }> {
  return engineSetPermission(sessionId, getPreset(mode).rules)
}

export function deleteEngineSession(sessionId: string): Promise<void> {
  return engineDeleteSession(sessionId)
}

export function abortEngineSession(sessionId: string): Promise<boolean> {
  return engineAbort(sessionId)
}

export function waitEngineIdle(sessionId: string, timeoutMs: number): Promise<boolean> {
  return engineWaitIdle(sessionId, timeoutMs)
}

export function summarizeEngineSession(
  sessionId: string,
  model: { providerID: string; modelID: string } | undefined,
): Promise<{ success: boolean; error?: string }> {
  return engineSummarize(sessionId, model)
}

export function sendEngineMessage(
  sessionId: string,
  text: string,
  signal: AbortSignal,
  model: { providerID: string; modelID: string; variant?: string } | undefined,
  attachments?: Attachment[],
): Promise<unknown> {
  const outgoing: OutgoingAttachment[] | undefined = attachments?.length ? toOutgoing(attachments) : undefined
  return engineSendMessage(sessionId, text, signal, model, outgoing)
}

export function subscribeEngineEvents(onEvent: (ev: unknown) => void): () => void {
  return engineSubscribe(onEvent)
}

export function sessionIsGone(error: unknown): boolean {
  return isSessionGone(error)
}

// ===== 互动工具回执（question / 权限） =====

/**
 * 发回执并**如实报告成败**。
 *
 * 以前这里是 `.catch(() => {})`：引擎没收到、端口没了、token 过期，都当成功，
 * 调用方随即清掉待答卡 —— 用户点了「允许」，工具却被当成拒绝、这一轮还没结束，
 * 界面却已经不显示卡片了（审计 P1-2）。返回 false 至少让卡片留着、提示可见。
 */
async function postJson(path: string, body: unknown): Promise<boolean> {
  const port = await enginePort()
  if (!port) return false
  const headers = await engineAuthHeaders({ 'Content-Type': 'application/json' })
  try {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
    return res.ok
  } catch {
    return false
  }
}

export function replyQuestion(questionId: string, answers: string[][]): Promise<boolean> {
  return postJson(`/question/${questionId}/reply`, { answers })
}

export function dismissQuestion(questionId: string): Promise<boolean> {
  return postJson(`/question/${questionId}/reject`, {})
}

export function replyPermissionRequest(
  sessionId: string,
  permissionId: string,
  response: 'once' | 'always' | 'reject',
): Promise<boolean> {
  return postJson(`/session/${sessionId}/permissions/${permissionId}`, {
    response,
    remember: response === 'always',
  })
}

// ===== 记账 =====

import type { LlmCallRecord } from '../../shared/llm-calls'

export type { LlmCallRecord }

export function recordLlmCall(record: LlmCallRecord): void {
  void logLLMCall(record)
}

export function removeLlmCallsForConversation(conversationId: string): void {
  void deleteLLMCallsByConversation(conversationId)
}

export function clearAllLlmCalls(): void {
  void clearAllLLMCalls()
}

// ===== 写章进度文件 =====

export interface WriteProgress {
  written?: number
  target?: number
}

/** 读写作进度文件；文件还不存在或解析失败就返回 null，不抛 */
export async function readWriteProgress(filePath: string): Promise<WriteProgress | null> {
  try {
    const r = await host.invoke('fs:read-file', filePath)
    if (!r?.success || !r.content) return null
    const p = JSON.parse(r.content) as WriteProgress
    return typeof p.written === 'number' ? p : null
  } catch {
    return null
  }
}

// ===== 错误归类 =====

/**
 * 中转把 wuqiao 当二次分发拦掉时的 403 文案。
 * 只认这一条：配额、鉴权、模型不存在这些 403/401 不重试，重试也没用还会拖慢报错。
 * 返回可直接展示的错误文本；不是这类拦截就返回 null。
 */
export function relayBlockReason(info: unknown): string | null {
  let raw = ''
  try { raw = JSON.stringify(info ?? {}) } catch { raw = String(info ?? '') }
  if (!/Antigravity|客户端存在异常|二次分发/.test(raw)) return null
  const err = (info as { error?: { message?: unknown; data?: { message?: unknown } } })?.error
  const text = err?.message ?? err?.data?.message
  return typeof text === 'string' && text.trim()
    ? text
    : '中转服务拦截了这次请求（客户端指纹风控，403）。'
}
