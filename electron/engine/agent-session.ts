/**
 * 原生引擎的会话。
 *
 * 一个会话 = 一个 pi Agent + 一份持久化 transcript。它对外只做两件事：
 *  - `send()`：跑一轮，返回 wuqiao 形状的 `{ info, parts }`；
 *  - `subscribe()`：把 pi 的事件翻译成 wuqiao 的 SSE 事件。
 *
 * 渲染层之所以不用改，是因为这里刻意复刻了 `wuqiao-client.ts` 已经吃过的形状：
 * 会话 id、`message.part.delta`、`message.part.updated`、`session.idle`。
 * 翻译层只做协议转换，不掺业务判断。
 */
import { Agent, type AgentEvent, type AgentMessage, type AgentTool } from '@mariozechner/pi-agent-core'
import { completeSimple, streamSimple, type AssistantMessage, type ImageContent, type Message, type Usage } from '@mariozechner/pi-ai'
import { Type } from 'typebox'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { promises as fsp } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { ToolRuntime } from './tools/runtime'
import { resolveEngineModelByKey, type ResolvedEngineModel } from './providers'
import { readSkill, skillsIndexPrompt } from './skills'
import { REPLY_TIMEOUT_MS, canSummarizeNow, createReplyHandle, modelNeedsSwap } from './session-guards'

export type EngineListener = (event: Record<string, unknown>) => void

/** wuqiao 的 FilePartInput 子集；url 是 data:<mime>;base64,<...>。 */
export interface EngineAttachment {
  mime: string
  filename?: string
  url: string
}

/** 与渲染层 permission-presets 同一套规则：后设的规则覆盖先设的。 */
export interface PermissionRule {
  permission: string
  action: 'allow' | 'ask' | 'deny'
  pattern?: string
}

interface StoredSession {
  id: string
  projectPath: string
  messages: AgentMessage[]
  modelID?: string
  /** 会话级权限规则要跟着落盘：引擎重启后续上会话时，不能退回"默认全放行" */
  permissionRules?: PermissionRule[]
  alwaysAllowed?: string[]
}

const SESSION_DIR = path.join(homedir(), '.wuqiao', 'engine', 'sessions')

/**
 * 会话 id 只允许这些字符：它会被拼进**文件路径**，而且 HTTP 路由的 id 是外部传进来的。
 * 不校验的话 `DELETE /session/..%2F..%2Ffoo` 能通过 path.join 跳出会话目录，
 * 删掉磁盘上任意一个 `.json`（本地服务虽然只监听 127.0.0.1，但任何本地进程都够得着）。
 */
export function isValidSessionId(id: string): boolean {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)
}

/** 已删除的会话 id（防止排队中的异步写把刚删掉的文件写回来） */
const deletedSessionIds = new Set<string>()

function sessionFile(id: string): string {
  return path.join(SESSION_DIR, `${id}.json`)
}

function randomId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

function now(): number {
  return Date.now()
}

function textOfParts(parts: unknown): string {
  if (!Array.isArray(parts)) return ''
  return parts
    .map((p) => (p && typeof p === 'object' && (p as { type?: string }).type === 'text'
      ? String((p as { text?: unknown }).text ?? '')
      : ''))
    .join('')
}

/** 读 wuqiao 的助手提示词。它是产品行为的真源，原生引擎不另写一份。 */
function systemPrompt(): string {
  const configPath = path.join(homedir(), '.config', 'wuqiao', 'wuqiao.json')
  const agentsPath = path.join(homedir(), '.config', 'wuqiao', 'AGENTS.md')
  let prompt = ''
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as { agent?: Record<string, { prompt?: string }> }
    prompt = config.agent?.wuqiao?.prompt || ''
  } catch { /* 首次启动还没有配置：用空提示词也比崩掉强 */ }
  try {
    prompt += `\n\n${readFileSync(agentsPath, 'utf8')}`
  } catch { /* 同上 */ }
  /* 技能索引：作家新建的技能必须出现在提示词里，否则写了没人用。
     正文不塞进来（几十个技能会吃掉上下文），只给名字 + 一句用途，命中时用 skill_read 现取。 */
  const index = skillsIndexPrompt()
  if (index) prompt += `\n\n${index}`
  return prompt.trim()
}

function toUsage(usage: Usage | undefined): Record<string, unknown> {
  const u = usage || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
  const cache = { read: u.cacheRead || 0, write: u.cacheWrite || 0 }
  return {
    input: u.input || 0,
    output: u.output || 0,
    reasoning: 0,
    total: u.totalTokens || ((u.input || 0) + (u.output || 0) + cache.read + cache.write),
    cache,
  }
}

export class NativeAgentSession {
  readonly id: string
  readonly projectPath: string
  private agent: Agent
  private runtime: ToolRuntime
  private resolved: ResolvedEngineModel
  private listeners = new Set<EngineListener>()
  private messageIds = new WeakMap<object, string>()
  private toolResults = new Map<string, { output: string; isError: boolean }>()
  private toolArgs = new Map<string, unknown>()
  /** 已经发过 text_delta 的 part（`${messageID}:${contentIndex}`）。短回复可能只给整段 text，没有 delta。 */
  private textStreamed = new Set<string>()
  private pendingQuestions = new Map<string, {
    resolve: (answers: string[][]) => void
    reject: (reason: string) => void
  }>()
  private pendingPermissions = new Map<string, (response: 'once' | 'always' | 'reject') => void>()
  private permissionRules: PermissionRule[] = []
  private alwaysAllowed = new Set<string>()
  private lastAssistant: AssistantMessage | null = null
  private step = 0
  private busy = false
  private disposed = false
  /** send() 已进入但还没走到 agent_start 的窗口期（busy 此时仍为 false） */
  private turnActive = false
  /* ===== 会话落盘 =====
   * `agent_end` 和 `send()` 的 finally 都会触发保存。约束：
   *   · 每轮最多写一次（finally 只在 agent_end 没来过时兜底）；
   *   · 异步串行写 + 临时文件 rename（崩在写一半不留半截 JSON），不阻塞主进程；
   *   · 内容没变就不写（比对上一次成功写出的 JSON）；
   *   · dispose 时把还没落盘的那一版同步补写（关引擎不能丢最后一轮）。 */
  private persistChain: Promise<void> = Promise.resolve()
  private persistSeq = 0
  private lastPersistedJson = ''
  private pendingJson: string | null = null
  /** 本轮是否已经落过盘（agent_end 写过，finally 就不重复写） */
  private persistedThisTurn = false
  /**
   * 本轮（一次 prompt）**权威的**片段序列：思考 / 正文 / 工具，按发生顺序。
   *
   * 为什么引擎要自己攒一份：UI 侧是逐条累加 SSE delta 画对话的，delta 丢一条、
   * 节流没刷到、或渲染掉一帧，界面就会停在句子中间。这份序列是引擎视角的事实，
   * 收尾时整包发给 UI 由它**整段替换**，不要让 UI 靠增量自证完整。
   */
  private roundParts: Array<{ k: 'text' | 'think' | 'tool'; text?: string; id?: string }> = []

  constructor(id: string, projectPath: string, runtime: ToolRuntime, modelKey?: { providerID?: string; modelID?: string }) {
    this.id = id
    this.projectPath = projectPath
    // 同一个 id 又被打开（理论上不会：id 是随机串），墓碑要撤掉，否则永远存不进去
    deletedSessionIds.delete(id)
    this.runtime = runtime
    this.resolved = resolveEngineModelByKey(modelKey?.providerID, modelKey?.modelID)
    this.agent = new Agent({
      initialState: {
        systemPrompt: systemPrompt(),
        model: this.resolved.model,
        thinkingLevel: 'off',
        tools: this.agentTools(),
        messages: [],
      },
      getApiKey: () => this.resolved.apiKey,
      /* 采样温度：模型参数在 models.json 里，而 pi 的 Model 结构没有 temperature 字段
         （它属于每次请求的 StreamOptions）。所以只能在这一层把温度注进**每一次真实请求**。
         不这么做的话，设置面板里改的温度对引擎完全无效——llm-controller 那条旧链路自己传了
         `request.temperature ?? model.temperature`，两条链路表现不一致，用户只会觉得"时灵时不灵"。
         读 `this.resolved.temperature` 而不是构造时快照：会话中途换模型要跟着换温度。 */
      streamFn: (model, context, options) => {
        const temperature = this.resolved.temperature
        return streamSimple(model, context, typeof temperature === 'number' ? { ...options, temperature } : options)
      },
      sessionId: id,
      beforeToolCall: async (context) => this.checkPermission(context.toolCall?.name || '', context.args),
    })
    this.agent.subscribe((event) => this.onAgentEvent(event))
    this.load()
  }

  /** pi 的工具 + 两个 wuqiao 内建工具（提问、任务清单）。 */
  private agentTools(): AgentTool<any>[] {
    /* 直接用 runtime 的 execute：它已经做了「已取消就抛」，抛出的错误原文就是工具失败原因
     * （pi 的契约是"抛错=失败"）。这里原来包了一层 try/catch 再 throw error，等于什么都没做。 */
    const tools: AgentTool<any>[] = this.runtime.tools.map((tool) => ({
      ...tool,
      label: tool.name,
    }))

    tools.push({
      name: 'skill_read',
      label: '读技能',
      description: '读一个技能的 SKILL.md（或它目录下的参考文件）。系统提示里列了技能名和用途，命中时先读全文再照它做。',
      parameters: Type.Object({
        name: Type.String(),
        file: Type.Optional(Type.String()),
      }),
      execute: async (_id, params: any) => {
        const content = readSkill(String(params?.name || ''), params?.file ? String(params.file) : undefined)
        return {
          content: [{ type: 'text' as const, text: content }],
          details: { name: params?.name, file: params?.file || 'SKILL.md' },
        }
      },
    })

    tools.push({
      name: 'question',
      label: '向作者提问',
      description: '当缺少关键信息、或需要作者在两个方案里拍板时，向作者提问。不要在能自行判断时滥用。',
      parameters: Type.Object({
        questions: Type.Array(Type.Object({
          question: Type.String(),
          header: Type.Optional(Type.String()),
          options: Type.Optional(Type.Array(Type.Object({
            label: Type.String(),
            description: Type.Optional(Type.String()),
          }))),
          multiple: Type.Optional(Type.Boolean()),
        })),
      }),
      execute: async (_id, params: any) => {
        const questions = Array.isArray(params?.questions) ? params.questions : []
        const questionId = randomId('que')
        /* 超时兜底见 createReplyHandle：10 分钟没有回执就从 pending 表里摘掉并按失败收尾 */
        const handle = createReplyHandle<string[][]>(
          REPLY_TIMEOUT_MS,
          '作者 10 分钟没有回应这张提问卡，已按未回答收尾',
          () => { this.pendingQuestions.delete(questionId) },
        )
        this.pendingQuestions.set(questionId, { resolve: handle.resolve, reject: handle.reject })
        this.emit({
          type: 'question.asked',
          properties: { id: questionId, sessionID: this.id, questions },
        })
        const answers = await handle.promise
        return {
          content: [{ type: 'text' as const, text: answers.length ? `作者回答：\n${answers.map((a) => a.join('；')).join('\n')}` : '作者没有回答。' }],
          details: { answers },
        }
      },
    })

    tools.push({
      name: 'todowrite',
      label: '更新任务清单',
      description: '维护当前任务的步骤清单。每次只保留当前有效步骤，完成一项就把状态改成 completed。',
      parameters: Type.Object({
        todos: Type.Array(Type.Object({
          content: Type.String(),
          status: Type.String(),
          priority: Type.Optional(Type.String()),
        })),
      }),
      execute: async (_id, params: any) => ({
        content: [{ type: 'text' as const, text: '任务清单已更新。' }],
        details: { todos: Array.isArray(params?.todos) ? params.todos : [] },
      }),
    })

    return tools
  }

  /** 渲染层的权限档位传过来；后设的规则覆盖先设的，和 wuqiao 的 merge 语义一致。 */
  setPermissionRules(rules: PermissionRule[]): void {
    this.permissionRules = Array.isArray(rules) ? rules.filter((r) => r && typeof r.permission === 'string') : []
    /* 整档切换后，"这次记住"的单项放行作废——它属于上一档。
     * 否则从「完全权限」切回「仅可查看」，之前 always 过的 bash 仍然能跑。 */
    this.alwaysAllowed.clear()
    this.persist()
  }

  /**
   * 把 wuqiao 的权限名映射到现有工具：读类工具归 read，写/改类归 edit。
   * novel_* 工具不在 wuqiao 的内建表里，必须自己归类，否则 read-only 档会把
   * 「读状态」也一起 deny。
   */
  private permissionCategory(toolName: string): string {
    if (toolName === 'question' || toolName === 'todowrite') return 'question'
    /* 先认「写」的动词，再按关键词猜「读」。
     *
     * 只按关键词猜会误伤：`novel_update_state` 里含 `state`，原来被判成 read ——
     * 而它是**写**工具（落盘角色状态/时间线）。结果是「只读」档位对它直接放行，
     * 权限档位名不副实。写类动词一律先归 edit，剩下的才看关键词。 */
    if (/^(?:novel_)?(?:write|update|set|create|delete|remove|restore|import|save|batch|apply|rename|finalize)/i.test(toolName)) {
      return 'edit'
    }
    if (/read|state|search|list|metric|context|review|check|scan|export|query|stat|outline|board|rank/i.test(toolName)) {
      return 'read'
    }
    return 'edit'
  }

  private resolvePermission(toolName: string): 'allow' | 'ask' | 'deny' {
    // 提问和任务清单只影响对话 UI，不读写书稿，永远不需要权限确认。
    if (toolName === 'question' || toolName === 'todowrite') return 'allow'
    if (this.alwaysAllowed.has(toolName)) return 'allow'
    const category = this.permissionCategory(toolName)
    let action: 'allow' | 'ask' | 'deny' | undefined
    for (const rule of this.permissionRules) {
      if (rule.permission === toolName || rule.permission === category || rule.permission === '*') {
        action = rule.action
      }
    }
    /* 没收到任何规则时的默认：读类放行，写/执行类先问。
     * 不能默认 allow——没有权限档的会话（例如引擎重启后续上的旧会话）会等于完全权限，
     * 模型可直接改盘/执行命令而界面不弹卡。 */
    return action ?? (category === 'read' ? 'allow' : 'ask')
  }

  /** 权限 hook：deny 直接拦，ask 弹卡片等作者点。 */
  private async checkPermission(toolName: string, args: unknown): Promise<{ block?: boolean; reason?: string } | undefined> {
    if (!toolName) return undefined
    const action = this.resolvePermission(toolName)
    if (action === 'allow') return undefined
    if (action === 'deny') {
      return { block: true, reason: `当前权限档位不允许使用工具 ${toolName}（${this.permissionCategory(toolName)}）。` }
    }
    const id = randomId('per')
    const patterns = [toolName]
    try {
      const summary = JSON.stringify(args ?? {})
      if (summary && summary !== '{}') patterns.push(summary.length > 180 ? `${summary.slice(0, 180)}…` : summary)
    } catch { /* 参数不可序列化就不展示 */ }
    const handle = createReplyHandle<'once' | 'always' | 'reject'>(
      REPLY_TIMEOUT_MS,
      '作者 10 分钟没有回应这张权限卡，已按拒绝收尾',
      () => {
        this.pendingPermissions.delete(id)
        /* 超时的语义 = 拒绝，不放行（不能"因为没人管"就允许写盘） */
        return 'reject' as const
      },
    )
    this.pendingPermissions.set(id, handle.resolve)
    this.emit({
      type: 'permission.asked',
      properties: {
        id,
        sessionID: this.id,
        permission: toolName,
        patterns,
        always: [toolName],
        metadata: { category: this.permissionCategory(toolName) },
      },
    })
    const response = await handle.promise
    if (response === 'reject') return { block: true, reason: `作者拒绝了工具 ${toolName} 的执行。` }
    if (response === 'always') {
      this.alwaysAllowed.add(toolName)
      this.persist()
    }
    return undefined
  }

  answerPermission(id: string, response: 'once' | 'always' | 'reject'): boolean {
    const resolve = this.pendingPermissions.get(id)
    if (!resolve) return false
    this.pendingPermissions.delete(id)
    resolve(response)
    return true
  }

  /** 提问工具等待作者；server 收到回复后调这里。 */
  answerQuestion(id: string, answers: string[][]): boolean {
    const pending = this.pendingQuestions.get(id)
    if (!pending) return false
    this.pendingQuestions.delete(id)
    pending.resolve(answers)
    return true
  }

  rejectQuestion(id: string, reason = '作者取消了这次提问'): boolean {
    const pending = this.pendingQuestions.get(id)
    if (!pending) return false
    this.pendingQuestions.delete(id)
    pending.reject(reason)
    return true
  }

  subscribe(listener: EngineListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: Record<string, unknown>): void {
    if (this.disposed) return
    for (const listener of this.listeners) {
      try { listener(event) } catch { /* 单个订阅者坏了不能影响这一轮 */ }
    }
  }

  /** 往本轮权威序列里追加一段（同类相邻合并，和 UI 的 parts 结构一致） */
  private appendRound(k: 'text' | 'think' | 'tool', value: string): void {
    if (!value) return
    const last = this.roundParts[this.roundParts.length - 1]
    if (k !== 'tool' && last && last.k === k) {
      last.text = (last.text || '') + value
      return
    }
    this.roundParts.push(k === 'tool' ? { k, id: value } : { k, text: value })
  }

  private assistantId(message: object): string {
    let id = this.messageIds.get(message)
    if (!id) {
      id = randomId('msg')
      this.messageIds.set(message, id)
    }
    return id
  }

  private onAgentEvent(event: AgentEvent): void {
    switch (event.type) {
      case 'agent_start':
        this.busy = true
        this.emit({ type: 'session.status', properties: { sessionID: this.id, status: { type: 'busy' } } })
        break
      case 'turn_start':
        this.step += 1
        this.emit({
          type: 'message.part.updated',
          properties: { part: { id: `step-${this.step}`, sessionID: this.id, type: 'step-start', step: this.step } },
        })
        break
      case 'message_start': {
        const message = event.message
        if (message.role === 'assistant') {
          const id = this.assistantId(message)
          /* 工具事件要带上当前 assistant 的 messageID；只在 message_end 赋值会让
           * 工具 part 的 messageID 落到上一条消息或 undefined，UI 分组会错。 */
          this.lastAssistant = message
          this.emit({ type: 'message.updated', properties: { info: this.infoOf(message, id) } })
        }
        break
      }
      case 'message_update':
        this.onMessageUpdate(event.message, event.assistantMessageEvent)
        break
      case 'message_end':
        if (event.message.role === 'assistant') {
          this.lastAssistant = event.message
          const id = this.assistantId(event.message)
          this.emit({ type: 'message.updated', properties: { info: this.infoOf(event.message, id) } })
          this.emit({
            type: 'message.part.updated',
            properties: {
              part: {
                id: `text-final-${id}`,
                sessionID: this.id,
                messageID: id,
                type: 'text',
                text: textOfParts(event.message.content),
              },
            },
          })
          /* 短回复可能只有一个整段 text、没有任何 text_delta；store 只累加 delta，
           *  不补这一发，UI 就只剩思考、没有正文。
           *
           * 判据必须是**这条消息的这个 block**有没有流过 delta（`textStreamed`），
           *   不能是「本轮有没有流过 delta」。一轮里模型会产出多条 assistant 消息
           *   （思考→调工具→再说话），第一条流过字、第二条是整段返回时，
           *   用「本轮」判会把第二条的正文整个吞掉——界面少一段、快照里也少一段。 */
          event.message.content.forEach((block, index) => {
            if (block.type !== 'text' || !block.text) return
            const key = `${id}:${index}`
            if (this.textStreamed.has(key)) return
            this.textStreamed.add(key)
            this.appendRound('text', block.text)
            this.emit({
              type: 'message.part.delta',
              properties: {
                sessionID: this.id,
                messageID: id,
                partID: `text-${id}-${index}`,
                field: 'text',
                delta: block.text,
              },
            })
          })
        }
        break
      case 'tool_execution_start':
        this.toolArgs.set(event.toolCallId, event.args)
        this.appendRound('tool', event.toolCallId)
        this.emit({
          type: 'message.part.updated',
          properties: {
            part: {
              id: event.toolCallId,
              sessionID: this.id,
              messageID: this.lastAssistant ? this.assistantId(this.lastAssistant) : undefined,
              type: 'tool',
              callID: event.toolCallId,
              tool: event.toolName,
              state: { status: 'running', input: event.args },
            },
          },
        })
        break
      case 'tool_execution_update':
        this.emit({
          type: 'tool.progress',
          properties: {
            sessionID: this.id,
            callID: event.toolCallId,
            content: event.partialResult?.content || [],
          },
        })
        break
      case 'tool_execution_end': {
        const output = textOfParts(event.result?.content) || (typeof event.result === 'string' ? event.result : '')
        this.toolResults.set(event.toolCallId, { output, isError: event.isError })
        this.emit({
          type: 'message.part.updated',
          properties: {
            part: {
              id: event.toolCallId,
              sessionID: this.id,
              messageID: this.lastAssistant ? this.assistantId(this.lastAssistant) : undefined,
              type: 'tool',
              callID: event.toolCallId,
              tool: event.toolName,
              state: {
                status: event.isError ? 'failed' : 'completed',
                input: this.toolArgs.get(event.toolCallId) ?? {},
                output,
                error: event.isError ? output : undefined,
              },
            },
          },
        })
        this.toolArgs.delete(event.toolCallId)
        break
      }
      case 'agent_end':
        this.busy = false
        this.persist()
        this.persistedThisTurn = true
        /* 收尾先把**权威序列**整包发出去，再发 idle。
           UI 拿到后整段替换这一轮的正文/思考/工具顺序，不再依赖增量是否补齐——
           「显示断了、复制完整」这类问题从数据源头消失，而不是在渲染层补。 */
        this.emit({
          type: 'session.snapshot',
          properties: {
            sessionID: this.id,
            parts: this.roundParts,
            text: this.roundParts.filter((p) => p.k === 'text').map((p) => p.text || '').join(''),
          },
        })
        this.emit({ type: 'session.idle', properties: { sessionID: this.id } })
        break
      default:
        break
    }
  }

  private onMessageUpdate(message: AgentMessage, update: unknown): void {
    if (message.role !== 'assistant') return
    const u = update as { type?: string; contentIndex?: number; delta?: string; partial?: AssistantMessage }
    const id = this.assistantId(message)
    if (!u.type) return
    if (u.type === 'text_start') {
      /* 不在这里发空 text part：store 的「有 text part 就不再兜底 content」会把
       * 后续整段回复挡掉。正文由 text_delta / message_end 补发。 */
      return
    } else if (u.type === 'text_delta') {
      const key = `${id}:${u.contentIndex}`
      this.textStreamed.add(key)
      this.appendRound('text', u.delta || '')
      this.emit({
        type: 'message.part.delta',
        properties: { sessionID: this.id, messageID: id, partID: `text-${id}-${u.contentIndex}`, field: 'text', delta: u.delta || '' },
      })
    } else if (u.type === 'thinking_start') {
      this.emit({
        type: 'message.part.updated',
        properties: { part: { id: `think-${id}-${u.contentIndex}`, sessionID: this.id, messageID: id, type: 'reasoning' } },
      })
    } else if (u.type === 'thinking_delta') {
      this.appendRound('think', u.delta || '')
      /* reasoning delta 用独立字段 field='reasoning' 发送。
       *
       * 不能和正文一样只靠 partID 前缀（`think-`）区分；UI 要先收到 part.updated
       * 登记过这个 id 才认得出是思考。那条 updated 丢失/延迟/对象 id 变了，
       * 整段思考就会被当成正文铺进对话。
       * 字段自己说明身份，UI 不必再靠登记表猜。 */
      this.emit({
        type: 'message.part.delta',
        properties: { sessionID: this.id, messageID: id, partID: `think-${id}-${u.contentIndex}`, field: 'reasoning', delta: u.delta || '' },
      })
    } else if (u.type === 'toolcall_end') {
      const call = (u as { toolCall?: { id: string; name: string; arguments: unknown } }).toolCall
      if (call) {
        this.emit({
          type: 'message.part.updated',
          properties: {
            part: {
              id: call.id,
              sessionID: this.id,
              messageID: id,
              type: 'tool',
              callID: call.id,
              tool: call.name,
              state: { status: 'pending', input: call.arguments },
            },
          },
        })
      }
    }
  }

  /** 粗略估算：中文约 1 字 1 token，代码/英文按 3.2 字符 1 token。只用于压缩前后对比。 */
  private estimateTokens(messages: readonly Message[] = this.agent.state.messages): number {
    let chars = 0
    for (const message of messages) {
      if (typeof message.content === 'string') chars += message.content.length
      else {
        for (const block of message.content) {
          if (block.type === 'text') chars += block.text.length
          else if (block.type === 'thinking') chars += block.thinking.length
          else if (block.type === 'toolCall') chars += JSON.stringify(block.arguments || {}).length + block.name.length
        }
      }
    }
    return Math.ceil(chars / 3.2)
  }

  /** 把会话压成一段纯文本交给模型总结；工具结果只保留头尾，避免摘要请求自己爆上下文。 */
  private transcriptForSummary(): string {
    const lines: string[] = []
    for (const message of this.agent.state.messages) {
      if (message.role === 'user') {
        const text = typeof message.content === 'string'
          ? message.content
          : message.content.map((b) => (b.type === 'text' ? b.text : '[图片]')).join('')
        if (text.trim()) lines.push(`【作者】${text}`)
      } else if (message.role === 'assistant') {
        const text = message.content.map((b) => {
          if (b.type === 'text') return b.text
          if (b.type === 'toolCall') return `[调用工具 ${b.name}]`
          return ''
        }).join('')
        if (text.trim()) lines.push(`【助手】${text}`)
      } else {
        const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
        if (text.trim()) lines.push(`【工具 ${message.toolName}】${text.slice(0, 1200)}`)
      }
    }
    const joined = lines.join('\n\n')
    return joined.length > 80_000 ? joined.slice(0, 80_000) + '\n…（后略）' : joined
  }

  /**
   * 把长会话压成一段摘要，并替换 agent 的上下文。
   *
   * 只保留摘要 + 最近两条消息：摘要本身进 system 之外的 user 消息，
   * 让模型知道「前面发生过什么」；最近两条保住当前正在做的事。
   * 不改 renderer 的本地历史——那是用户的消息账本，压缩只压缩引擎侧。
   */
  async summarize(): Promise<{ success: boolean; summary?: string; error?: string; beforeTokens?: number; afterTokens?: number }> {
    const before = this.agent.state.messages
    const beforeTokens = this.estimateTokens(before)
    /* 忙闲校验：压缩会整段替换 `agent.state.messages`，跟正在跑的一轮（工具结果还没回填）
       交错时，可能把摘要和现场拆开，落盘/下一轮上下文都会错位（审计 P1-2）。
       这里只在空闲时允许压缩；渲染层的自动压缩本来就在空闲阈值触发，正常路径不受影响。 */
    const guard = canSummarizeNow(this.busy, this.turnActive)
    if (!guard.ok) {
      return { success: false, error: guard.error, beforeTokens }
    }
    if (before.length < 4) return { success: false, error: '会话太短，不需要压缩', beforeTokens }
    const transcript = this.transcriptForSummary()
    if (!transcript.trim()) return { success: false, error: '没有可压缩的内容', beforeTokens }
    try {
      const result = await completeSimple(
        this.resolved.model,
        {
          systemPrompt: '你是一个对话压缩器。把下面的小说创作对话压成一段事实摘要：保留书名/章节/人物/设定决策、作者明确要求、已完成和未完成的事项。不要评价，不要续写，不要遗漏关键约束。用中文，300–800 字。',
          messages: [{ role: 'user', content: `请压缩这段对话：\n\n${transcript}`, timestamp: now() }],
        },
        /* 压缩也要带温度：这是同一份模型的调用，走默认温度会出现
           「正文按 0.7 写、摘要按上游默认值生成」，摘要的措辞跟着漂。 */
        {
          apiKey: this.resolved.apiKey,
          maxTokens: 1500,
          ...(typeof this.resolved.temperature === 'number' ? { temperature: this.resolved.temperature } : {}),
        },
      )
      const summary = result.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('')
        .trim()
      if (!summary) return { success: false, error: '模型没有返回摘要', beforeTokens }

      const recent = before.slice(-2)
      const summaryMessage: Message = {
        role: 'user',
        content: `【此前对话摘要】\n${summary}\n\n以上是更早对话的压缩摘要。请基于它继续，不要重复已完成的事。`,
        timestamp: now(),
      }
      this.agent.state.messages = [summaryMessage, ...recent]
      const afterTokens = this.estimateTokens(this.agent.state.messages)
      this.persist()
      this.emit({
        type: 'message.updated',
        properties: {
          info: {
            id: randomId('cmp'),
            sessionID: this.id,
            role: 'assistant',
            summary: true,
            compaction: { status: 'completed', summary, beforeTokens, afterTokens },
          },
        },
      })
      return { success: true, summary, beforeTokens, afterTokens }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[engine] 压缩会话 ${this.id} 失败：${message}`)
      return { success: false, error: message, beforeTokens }
    }
  }

  private infoOf(message: AssistantMessage, id: string): Record<string, unknown> {    const usage = toUsage(message.usage)
    return {
      id,
      sessionID: this.id,
      role: 'assistant',
      time: { created: message.timestamp || now(), completed: now() },
      modelID: message.model,
      providerID: message.provider,
      cost: message.usage?.cost?.total || 0,
      tokens: usage,
      ...(message.errorMessage ? { error: { message: message.errorMessage } } : {}),
    }
  }

  /** 把最后一条 assistant 消息转成 wuqiao 的 part 数组（POST 响应用）。 */
  private responseParts(): Array<Record<string, unknown>> {
    const message = this.lastAssistant
    if (!message) return []
    const id = this.assistantId(message)
    const parts: Array<Record<string, unknown>> = []
    message.content.forEach((block, index) => {
      if (block.type === 'text') {
        parts.push({ id: `text-${id}-${index}`, sessionID: this.id, messageID: id, type: 'text', text: block.text })
      } else if (block.type === 'toolCall') {
        const result = this.toolResults.get(block.id)
        parts.push({
          id: block.id,
          sessionID: this.id,
          messageID: id,
          type: 'tool',
          callID: block.id,
          tool: block.name,
          state: {
            status: result?.isError ? 'failed' : 'completed',
            input: block.arguments,
            output: result?.output || '',
          },
        })
      }
    })
    return parts
  }

  /** 把 FilePartInput 拆成 pi 的 prompt 文本 + 图片；不支持的格式明确告知，不静默丢。 */
  private promptWithAttachments(text: string, attachments?: EngineAttachment[]): { input: string; images: ImageContent[] } {
    const images: ImageContent[] = []
    const notes: string[] = []
    for (const a of attachments || []) {
      const url = String(a.url || '')
      if (!url.startsWith('data:')) continue
      const comma = url.indexOf(',')
      if (comma < 0) continue
      const meta = url.slice(5, comma)
      const isBase64 = /;base64/i.test(meta)
      const mime = (a.mime || meta.split(';')[0] || 'application/octet-stream').toLowerCase()
      const payload = isBase64 ? url.slice(comma + 1) : decodeURIComponent(url.slice(comma + 1))
      if (mime.startsWith('image/')) {
        images.push({ type: 'image', data: payload, mimeType: mime })
        continue
      }
      if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') {
        const body = isBase64 ? Buffer.from(payload, 'base64').toString('utf8') : payload
        notes.push(`\n\n[附件：${a.filename || '未命名'}]\n${body.slice(0, 20000)}`)
        continue
      }
      notes.push(`\n\n[附件：${a.filename || '未命名'}（${mime}）。当前引擎只解析图片和文本文件，这个格式请让作者转成文本。]`)
    }
    return { input: `${text}${notes.join('')}`.trim(), images }
  }

  /** 跑一轮。attachments 只支持 data URL（渲染层就是这么传的）。 */
  async send(text: string, modelKey?: { providerID?: string; modelID?: string }, variant?: string, attachments?: EngineAttachment[]): Promise<{
    info: Record<string, unknown>
    parts: Array<Record<string, unknown>>
  }> {
    /* 同一会话同时只允许一轮。`busy` 是 agent_start 事件里才置位的，
     * 两条 POST 在事件到达前都能通过检查 → 两个 prompt 交错改 systemPrompt / 模型 /
     * roundParts，事件流写进同一条消息。这里在**任何 await 之前**同步占位。 */
    if (this.turnActive) throw new Error('这个会话上一轮还没结束，请等它结束或先停止')
    this.turnActive = true
    try {
      return await this.runTurn(text, modelKey, variant, attachments)
    } finally {
      this.turnActive = false
    }
  }

  private async runTurn(text: string, modelKey?: { providerID?: string; modelID?: string }, variant?: string, attachments?: EngineAttachment[]): Promise<{
    info: Record<string, unknown>
    parts: Array<Record<string, unknown>>
  }> {
    const { input, images } = this.promptWithAttachments(text, attachments)
    if (!input.trim() && images.length === 0) throw new Error('消息为空')
    if (modelKey?.modelID) {
      const next = resolveEngineModelByKey(modelKey.providerID, modelKey.modelID)
      if (modelNeedsSwap(this.resolved, next)) {
        this.resolved = next
        this.agent.state.model = next.model
      }
    }
    /* wuqiao 的变体名是 off/low/high/max；pi 的思考档是 off/minimal/low/medium/high/xhigh。
     *   `max` 必须映射到 `xhigh`——原样丢给 pi 会落到 off，用户选了最高档却完全不思考。 */
    const variantMap: Record<string, 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'> = {
      minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', max: 'xhigh', xhigh: 'xhigh',
    }
    this.agent.state.thinkingLevel = (variant && variantMap[variant]) || 'off'
    /* 每轮重算系统提示：作家可能在会话中途新建了技能，不刷新就永远看不到。
       代价是读一次 AGENTS.md + 扫一遍 skills 目录（毫秒级）。 */
    this.agent.state.systemPrompt = systemPrompt()
    this.lastAssistant = null
    this.toolResults.clear()
    this.textStreamed.clear()
    this.roundParts = []
    this.persistedThisTurn = false
    this.emit({ type: 'session.status', properties: { sessionID: this.id, status: { type: 'busy' } } })
    let promptError: string | undefined
    try {
      await this.agent.prompt(input, images)
    } catch (error) {
      promptError = error instanceof Error ? error.message : String(error)
    } finally {
      this.busy = false
      /* agent_end 正常来过就不用再写一遍（历史上这里和 agent_end 各写一次整段历史）；
       * 只有"没收到 agent_end"（prompt 抛错 / 被中止且引擎没发收尾）才兜底。 */
      if (!this.persistedThisTurn) this.persist()
      /* prompt 抛错时 agent_end 不一定来；不发 idle，UI 会永远转圈。 */
      if (promptError) this.emit({ type: 'session.idle', properties: { sessionID: this.id } })
    }
    const info = this.lastAssistant ? this.infoOf(this.lastAssistant, this.assistantId(this.lastAssistant)) : {
      id: randomId('msg'),
      sessionID: this.id,
      role: 'assistant',
      tokens: toUsage(undefined),
    }
    if (promptError) info.error = { message: promptError }
    return { info, parts: this.responseParts() }
  }

  abort(): void {
    for (const [id, resolve] of this.pendingPermissions) {
      this.pendingPermissions.delete(id)
      resolve('reject')
    }
    /* 提问工具也在等一个 Promise：只 abort agent 不会让它落地，
     * 那一轮的 promise 链就永远挂着（工具不返回 → 本轮不结束 → 后面的排队消息也发不出去）。
     * 停止 = 作者不打算回答，按"拒绝"收尾，和权限卡片同一个语义。 */
    for (const [id, pending] of this.pendingQuestions) {
      this.pendingQuestions.delete(id)
      pending.reject('作者中止了这一轮，提问作废')
    }
    this.agent.abort()
  }

  isBusy(): boolean {
    return this.busy
  }

  private load(): void {
    try {
      if (!existsSync(sessionFile(this.id))) return
      const stored = JSON.parse(readFileSync(sessionFile(this.id), 'utf8')) as StoredSession
      if (Array.isArray(stored.messages)) this.agent.state.messages = stored.messages as Message[]
      if (Array.isArray(stored.permissionRules)) {
        this.permissionRules = stored.permissionRules.filter((r) => r && typeof r.permission === 'string')
      }
      if (Array.isArray(stored.alwaysAllowed)) {
        this.alwaysAllowed = new Set(stored.alwaysAllowed.filter((n): n is string => typeof n === 'string'))
      }
      if (stored.modelID) {
        const next = resolveEngineModelByKey(undefined, stored.modelID)
        this.resolved = next
        this.agent.state.model = next.model
      }
    } catch (err) {
      console.warn(`[engine] 读取会话 ${this.id} 失败：${String(err)}`)
    }
  }

  private persist(): void {
    let json: string
    try {
      const data: StoredSession = {
        id: this.id,
        projectPath: this.projectPath,
        messages: this.agent.state.messages,
        modelID: this.resolved.model.id,
        permissionRules: this.permissionRules,
        alwaysAllowed: [...this.alwaysAllowed],
      }
      json = JSON.stringify(data)
    } catch (err) {
      console.warn(`[engine] 保存会话 ${this.id} 失败：${String(err)}`)
      return
    }
    // 历史没变（比如纯 UI 事件、重复触发的收尾）就一个字节都不写
    if (json === this.lastPersistedJson) return

    const target = sessionFile(this.id)
    const temp = `${target}.${++this.persistSeq}.tmp`
    this.pendingJson = json
    this.persistChain = this.persistChain.then(async () => {
      /* dispose 已经把最新一版同步写掉了；排队里的旧版不能再盖回去 */
      if (this.disposed || deletedSessionIds.has(this.id)) return
      try {
        await fsp.mkdir(SESSION_DIR, { recursive: true })
        await fsp.writeFile(temp, json, 'utf8')
        await fsp.rename(temp, target)
        this.lastPersistedJson = json
        if (this.pendingJson === json) this.pendingJson = null
      } catch (err) {
        console.warn(`[engine] 保存会话 ${this.id} 失败：${String(err)}`)
        await fsp.rm(temp, { force: true }).catch(() => undefined)
      }
    })
  }

  /** 同步补写最后一版（只在 dispose 用：异步写没完成进程就退了会丢一轮） */
  private flushPersist(): void {
    const json = this.pendingJson
    if (!json) return
    if (deletedSessionIds.has(this.id)) { this.pendingJson = null; return }
    const target = sessionFile(this.id)
    const temp = `${target}.${++this.persistSeq}.tmp`
    try {
      mkdirSync(SESSION_DIR, { recursive: true })
      // 同样先写临时文件再 rename：半截 JSON 比没有更糟（下次续会话会直接读挂）
      writeFileSync(temp, json, 'utf8')
      renameSync(temp, target)
      this.lastPersistedJson = json
      this.pendingJson = null
    } catch (err) {
      console.warn(`[engine] 落盘会话 ${this.id} 失败：${String(err)}`)
      try { rmSync(temp, { force: true }) } catch { /* 清不掉下次启动也能忽略 */ }
    }
  }

  /**
   * 只释放内存里的东西，**不删 transcript 文件**。
   *
   * 会话文件是上下文的唯一备份，可能要用同一个 id 续上；只有用户明确删对话才该删。
   * 这里不能 rmSync：server.close()（换书 / 改模型配置 / 退出）会对每个会话调 dispose，
   * 一次关闭就会清空所有对话的引擎侧记忆。
   */
  dispose(): void {
    this.disposed = true
    /* 先停模型请求：关闭项目/切书时如果一轮还在跑，不 abort 的话
     * 它会在数据库关闭后继续读项目文件（工具访问已删的库），还会把残缺的
     * 助手消息写进会话。abort 是同步触发的，随后再落盘现有消息。 */
    try { this.agent.abort() } catch { /* 已经结束 */ }
    // 异步写可能还没排到：同步补一版，别让"关引擎"吞掉最后一轮
    this.flushPersist()
    this.listeners.clear()
    for (const [id] of this.pendingQuestions) this.rejectQuestion(id)
    for (const [id, resolve] of this.pendingPermissions) {
      this.pendingPermissions.delete(id)
      resolve('reject')
    }
  }
}

/** 只给「用户删对话」用：不传合法 id 一律不动盘。 */
export function deleteStoredSession(id: string): void {
  if (!isValidSessionId(id)) return
  /* 墓碑：删除后，异步写队列里尚未落地的过期版本不能再把文件写回来。
   * （dispose 已经同步补写过一版，DELETE 的顺序是 dispose → 删文件；
   *   但更早排队的异步写可能刚好在删完之后才 rename 落地。） */
  deletedSessionIds.add(id)
  try { rmSync(sessionFile(id), { force: true }) } catch { /* 不存在 */ }
}

/** 这个 id 有没有落过盘的 transcript；有的话返回它属于哪本书（用于跨重启续用）。 */
export function storedSessionProject(id: string): string | null {
  if (!isValidSessionId(id)) return null
  try {
    const stored = JSON.parse(readFileSync(sessionFile(id), 'utf8')) as StoredSession
    return typeof stored.projectPath === 'string' && stored.projectPath ? stored.projectPath : null
  } catch {
    return null
  }
}

export function listStoredSessions(): string[] {
  try {
    return readdirSync(SESSION_DIR).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''))
  } catch {
    return []
  }
}
