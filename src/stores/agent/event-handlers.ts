import { appendPart } from './message-utils'
import type {
  AgentMessage, MessagePart, TodoItem,
  PendingQuestion, PendingPermission, PendingQuestionItem,
} from './types'
import type { RoundRuntime } from './round-context'
import { classifyTool, pickToolPath } from '../../components/panels/agent/tool-labels'
import { resolveBookDocKey } from '../../shared/book-docs'

/* eslint-disable @typescript-eslint/no-explicit-any -- 引擎事件结构动态，按载荷分支收窄 */

/** 事件处理器对 store 的反向通道：只给补丁，不直接改会话数组 */
export interface EventSink {
  patchAssistant(updater: (m: AgentMessage) => AgentMessage): void
  markStreaming(): void
  setPendingQuestion(q: PendingQuestion): void
  setPendingPermission(p: PendingPermission): void
  captureTodos(convId: string, args: unknown): void
  startProgressPoll(toolId: string): void
  stopProgressPoll(toolId: string): void
  projectRoot(): string
  globalEffort(): string
}

/** 把工具表同步进有序片段：toolSeen 里每个工具都必须在 parts 里有一段 */
function syncToolParts(rt: RoundRuntime): void {
  const inParts = new Set(rt.parts.filter(p => p.k === 'tool').map(p => (p as { id: string }).id))
  for (const id of rt.toolSeen.keys()) {
    if (!inParts.has(id)) rt.parts = [...rt.parts, { k: 'tool', id }]
  }
}

export function createEventHandler(rt: RoundRuntime, sink: EventSink, getSessionId: () => string): (ev: any) => void {
  const setActivity = (v: string): void => {
    if (rt.activity === v) return
    rt.activity = v
    sink.patchAssistant(m => ({ ...m, activity: v, stepCount: rt.stepCount, lastActiveAt: rt.lastActiveAt }))
  }

  const flushThinking = (): void => {
    sink.patchAssistant(m => ({
      ...m, thinking: true, thinkingContent: rt.thinkingAcc, parts: rt.parts,
      stepCount: rt.stepCount, lastActiveAt: rt.lastActiveAt,
    }))
  }

  return (ev: any): void => {
    try {
      const sid = getSessionId()
      const props = ev.properties || {}
      const info = props.info || {}
      if (props.sessionID && props.sessionID !== sid) return
      if (props.part?.sessionID && props.part.sessionID !== sid) return

      // 引擎收尾发的权威快照：整段替换，增量只负责"正在打字"的观感
      if (ev.type === 'session.snapshot') {
        if (rt.deltaTimer) { clearTimeout(rt.deltaTimer); rt.deltaTimer = null }
        const raw = Array.isArray(props.parts) ? props.parts : []
        // 快照来自引擎，只带 k 与文本；思考行不再算耗时，所以不需要本地
        // 时间戳回填——v3 删掉了 at/doneAt，这里保持与 localStorage 旧数据兼容
        // （旧 parts 里的多余字段会在下一次整段替换时自然消失）。
        const snapshotParts: MessagePart[] = raw.map((p: any) => {
          if (p?.k === 'tool') return { k: 'tool' as const, id: String(p.id || '') }
          if (p?.k === 'think') return { k: 'think' as const, text: String(p?.text || '') }
          return { k: 'text' as const, text: String(p?.text || '') }
        })
        const fullText = String(props.text || '')
        rt.acc = fullText || rt.acc
        rt.parts = snapshotParts
        sink.patchAssistant(m => ({
          ...m,
          content: fullText || m.content,
          parts: snapshotParts,
          thinking: false,
          streaming: false,
          activity: '',
          lastActiveAt: rt.lastActiveAt,
        }))
        return
      }

      if (ev.type === 'session.idle') {
        // 收尾把本地累加器刷进消息：最后一个 delta 可能还在节流窗口里
        if (rt.deltaTimer) { clearTimeout(rt.deltaTimer); rt.deltaTimer = null }
        sink.patchAssistant(m => ({
          ...m,
          content: rt.acc || m.content,
          parts: rt.parts.length ? rt.parts : m.parts,
          streaming: false,
          thinking: false,
          activity: '',
        }))
        return
      }

      if (ev.type === 'session.status' && props.status?.type === 'busy') {
        rt.lastActiveAt = Date.now()
        sink.patchAssistant(m => ({ ...m, lastActiveAt: rt.lastActiveAt }))
        return
      }

      // 上下文压缩：长会话到阈值时的一段无 delta 长停顿，活动行如实标明
      const isCompaction =
        info.summary === true ||
        (typeof info.summary === 'string' && info.summary.trim() !== '') ||
        info.compacted === true ||
        info.compaction != null
      if (ev.type === 'message.updated' && isCompaction) {
        setActivity('正在压缩上下文（长对话的正常步骤）')
        const summaryText = typeof info.summary === 'string' && info.summary.trim() !== ''
          ? info.summary
          : (typeof (info as { compaction?: { summary?: string } }).compaction?.summary === 'string'
              ? (info as { compaction: { summary: string } }).compaction.summary
              : undefined)
        sink.patchAssistant(m => ({
          ...m,
          lastActiveAt: rt.lastActiveAt,
          compaction: { status: summaryText ? 'completed' : 'running', summary: summaryText },
        }))
        return
      }

      if (ev.type === 'question.asked' || ev.type === 'question.v2.asked') {
        sink.setPendingQuestion({
          id: String(props.id || ev.id || ''),
          sessionID: String(props.sessionID || sid),
          questions: Array.isArray(props.questions)
            ? props.questions as PendingQuestionItem[]
            : [],
        })
        return
      }

      if (ev.type === 'permission.asked' || ev.type === 'permission.v2.asked') {
        const patterns = Array.isArray(props.patterns)
          ? props.patterns as string[]
          : Array.isArray(props.resources) ? props.resources as string[] : []
        sink.setPendingPermission({
          id: String(props.id || ev.id || ''),
          sessionID: String(props.sessionID || sid),
          permission: String(props.permission || props.action || ''),
          patterns,
          always: Array.isArray(props.always) ? props.always as string[] : [],
          metadata: (props.metadata || {}) as Record<string, unknown>,
        })
        return
      }

      if (ev.type === 'session.next.tool.progress' || ev.type === 'tool.progress') {
        const callID = props.callID
        const content = Array.isArray(props.content) ? props.content : []
        const text = content
          .map((c: any) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : ''))
          .join('')
        if (callID && text) {
          sink.patchAssistant(m => ({
            ...m,
            toolCalls: (m.toolCalls || []).map(t =>
              t.id === callID ? { ...t, progressOutput: (t.progressOutput || '') + text } : t,
            ),
          }))
        }
        return
      }

      // 思考增量：先认 field，再认 partID 登记表，两条都不成立才当正文
      if (ev.type === 'message.part.delta' && typeof props.delta === 'string'
        && (props.field === 'reasoning' || String(props.partID || '').startsWith('think-'))) {
        sink.markStreaming()
        if (sink.globalEffort() === 'off') return
        if (props.partID && !rt.reasonPartIds.has(props.partID)) rt.reasonPartIds.add(props.partID)
        rt.thinkingAcc += props.delta
        rt.parts = appendPart(rt.parts, 'think', props.delta)
        rt.lastActiveAt = Date.now()
        setActivity('思考中')
        const tn = Date.now()
        if (tn - rt.lastReasoningFlush >= 200) {
          rt.lastReasoningFlush = tn
          flushThinking()
        }
        return
      }

      if (ev.type === 'message.part.delta' && props.field === 'text' && typeof props.delta === 'string') {
        sink.markStreaming()
        if (rt.reasonPartIds.has(props.partID)) {
          if (sink.globalEffort() === 'off') return
          rt.thinkingAcc += props.delta
          rt.parts = appendPart(rt.parts, 'think', props.delta)
          rt.lastActiveAt = Date.now()
          setActivity('思考中')
          const tn = Date.now()
          if (tn - rt.lastReasoningFlush >= 200) {
            rt.lastReasoningFlush = tn
            flushThinking()
          }
          return
        }
        rt.acc += props.delta
        rt.parts = appendPart(rt.parts, 'text', props.delta)
        if (!rt.firstTokenAt) rt.firstTokenAt = Date.now()
        rt.lastActiveAt = Date.now()
        setActivity('正在输出')
        const now = Date.now()
        if (now - rt.lastDeltaFlush >= 80) {
          rt.lastDeltaFlush = now
          sink.patchAssistant(m => ({ ...m, streaming: true, thinking: false, content: rt.acc, parts: rt.parts }))
        } else if (!rt.deltaTimer) {
          rt.deltaTimer = setTimeout(() => {
            rt.deltaTimer = null
            rt.lastDeltaFlush = Date.now()
            sink.patchAssistant(m => ({ ...m, streaming: true, content: rt.acc, parts: rt.parts }))
          }, 80 - (now - rt.lastDeltaFlush))
        }
        return
      }

      if (ev.type === 'message.part.updated' && props.part) {
        const part = props.part
        rt.lastActiveAt = Date.now()

        if (part.type === 'step-start') {
          rt.stepCount++
          setActivity(`第 ${rt.stepCount} 步`)
          sink.patchAssistant(m => ({ ...m, stepCount: rt.stepCount, lastActiveAt: rt.lastActiveAt }))
        }

        if (part.type === 'reasoning') {
          if (part.id) rt.reasonPartIds.add(part.id)
          if (sink.globalEffort() === 'off') return
          setActivity('思考中')
          sink.patchAssistant(m => ({ ...m, thinking: true, lastActiveAt: rt.lastActiveAt }))
          return
        }

        if (part.type === 'step-finish' || part.type === 'text' || part.type === 'step-start') {
          if (part.type === 'text' && !rt.firstTokenAt && typeof part.text === 'string' && part.text.length > 0) {
            rt.firstTokenAt = Date.now()
          }
          sink.patchAssistant(m => (m.thinking ? { ...m, thinking: false, lastActiveAt: rt.lastActiveAt } : m))
          return
        }

        if (part.type === 'tool') {
          const rawId = String(part.callID || part.id || '')
          const toolName = String(part.tool || 'tool')
          const st = part.state?.status as string

          if (st === 'pending' && rawId && !rt.toolSeen.has(rawId)) {
            rt.toolSeen.set(rawId, {
              id: rawId, toolName, arguments: part.state?.input || {}, status: 'pending',
            })
            syncToolParts(rt)
            sink.patchAssistant(m => ({ ...m, toolCalls: Array.from(rt.toolSeen.values()), parts: rt.parts }))
            return
          }

          if (st === 'running') {
            // 只写静态活动文案（`正在调用 X`），不显示秒数；下面的累计仅用于轮次统计
            setActivity(`正在调用 ${toolName}`)
            if (rawId) rt.toolStartAt.set(rawId, Date.now())
          } else if (st === 'completed' || st === 'failed') {
            const t0 = rawId ? rt.toolStartAt.get(rawId) : undefined
            if (t0 !== undefined) {
              rt.toolMsAcc += Math.max(0, Date.now() - t0)
              rt.toolStartAt.delete(rawId)
            }
            // 写类工具完成后记一条改动文件；失败的写没落盘，不记。
            // 账本挂两份：本轮的 rt.artifacts（收尾用）+ 消息上的 artifacts（落盘用）。
            // **界面上运行中不渲染**，整轮跑完才汇总成「本次产物」。
            if (st === 'completed') {
              const writeArgs = (part.state?.input || {}) as Record<string, unknown>
              const rawPath = pickToolPath(writeArgs)
              if (rawPath && classifyTool(toolName) === 'write') {
                const root = sink.projectRoot()
                const isAbs = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(rawPath)
                /* 工具小名不是路径：novel_update_state 收的是 file=worldbuilding，
                   那是「世界观」这个文档的键。照原样拼到书根下，就得到
                   `<书>/worldbuilding`——一个永远不存在的路径，卡片点开必然 ENOENT。
                   先按文档键解析成 <书>/小说资料/世界观.md，再拼根目录。 */
                const docPath = !isAbs && root ? resolveBookDocKey(root, rawPath) : undefined
                const p = docPath || (isAbs || !root ? rawPath : `${root}/${rawPath.replace(/^[\\/]+/, '')}`)
                const name = p.split(/[/\\]/).filter(Boolean).pop() || p
                const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '')
                const outsideProject = !!root && !norm(p).startsWith(norm(root) + '/') && norm(p) !== norm(root)
                if (!rt.artifacts.some(a => a.path === p)) {
                  rt.artifacts.push({ type: 'file_modified', name, path: p, outsideProject })
                  /* 同步挂到消息上（界面上**运行中不渲染**，见 AgentMessage 的 !streaming 判断）。
                     为什么还要挂：进程被关掉时这一轮的产物账不能跟着丢 ——
                     落盘的 messages 里得有它，重启读回时才能把"其实已经改了这些文件"交代出来。 */
                  sink.patchAssistant(m => ({
                    ...m,
                    artifacts: [...(m.artifacts || []), { type: 'file_modified' as const, name, path: p, outsideProject }],
                  }))
                }
              }
            }
          }

          if (st === 'completed' || st === 'failed') {
            let existing = rawId ? rt.toolSeen.get(rawId) : undefined
            if (!existing) {
              for (const v of rt.toolSeen.values()) {
                if (v.toolName === toolName && v.status === 'running') { existing = v; break }
              }
            }
            const id = existing?.id || rawId || `oc-${rt.toolSeen.size}`
            const finalArgs = part.state?.input || existing?.arguments || {}
            // 收尾迁移：先带上已有记录的字段（结果/输出），再覆盖状态与入参
            rt.toolSeen.set(id, {
              ...(existing ?? {}),
              id,
              toolName,
              arguments: finalArgs,
              status: st === 'completed' ? 'completed' : 'failed',
              result: part.state?.output ? JSON.stringify(part.state.output).slice(0, 800) : existing?.result,
              progressLabel: undefined,
            })
            if (toolName === 'todowrite') sink.captureTodos(rt.convId, finalArgs)
            sink.stopProgressPoll(id)
            syncToolParts(rt)
            sink.patchAssistant(m => ({ ...m, toolCalls: Array.from(rt.toolSeen.values()), parts: rt.parts }))
          } else if (!rt.toolSeen.has(rawId) && !Array.from(rt.toolSeen.values()).some(v => v.toolName === toolName && v.status === 'running')) {
            const startArgs = part.state?.input || {}
            const newToolId = rawId || `oc-${rt.toolSeen.size}`
            rt.toolSeen.set(newToolId, { id: newToolId, toolName, arguments: startArgs, status: 'running' })
            syncToolParts(rt)
            sink.patchAssistant(m => ({ ...m, streaming: true, toolCalls: Array.from(rt.toolSeen.values()), parts: rt.parts }))
            if (toolName === 'todowrite') sink.captureTodos(rt.convId, startArgs)
            if (toolName === 'novel_write_chapter') sink.startProgressPoll(rawId || `oc-${rt.toolSeen.size}`)
          }
        }
      } else if (ev.type === 'message.updated' && info.sessionID === sid) {
        // 工具状态批量补同步
        if (info.toolCalls?.length) {
          for (const tc of info.toolCalls) {
            rt.toolSeen.set(tc.id, {
              id: tc.id, toolName: tc.toolName || 'tool', arguments: tc.input || {}, status: 'completed',
            })
            sink.stopProgressPoll(tc.id)
          }
          syncToolParts(rt)
          sink.patchAssistant(m => ({ ...m, toolCalls: Array.from(rt.toolSeen.values()), parts: rt.parts }))
        }
      }
    } catch { /* 事件解析错误跳过 */ }
  }
}

/** todowrite 参数 → 会话任务清单；参数不合形状就整块忽略 */
export function parseTodos(args: unknown): TodoItem[] {
  const raw = (args as { todos?: unknown })?.todos
  if (!Array.isArray(raw)) return []
  const todos: TodoItem[] = []
  for (const t of raw) {
    const o = t as { content?: unknown; status?: unknown; priority?: unknown }
    const content = typeof o?.content === 'string' ? o.content.trim() : ''
    if (!content) continue
    const status: TodoItem['status'] = o?.status === 'completed' ? 'completed'
      : o?.status === 'in_progress' ? 'in_progress'
      : o?.status === 'cancelled' ? 'cancelled'
      : 'pending'
    todos.push({
      content,
      status,
      ...(typeof o?.priority === 'string' ? { priority: o.priority } : {}),
    })
  }
  return todos
}
