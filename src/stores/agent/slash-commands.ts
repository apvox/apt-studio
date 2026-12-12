import type { AgentConversation, AgentMessage } from './types'
import { parseSlashCommand } from '../../services/agent/intent-router'
import { QUICK_PROMPTS } from '../../services/agent/quick-actions'
import { buildHelpText } from './context-blocks'

/**
 * `/` 命令的分发。
 *
 * 从 sendMessage 里拆出来的原因：这段是**早退路径**的集中地 ——
 * `/clear` `/new` `/help` 三条都在"本轮占用"已置位之后直接返回，
 * 少调一次 `release()` 就会让 `roundInFlight` 永久为真，
 * 之后每条消息都被当成繁忙塞进队列、界面不报错也不动。
 *
 * 所以这里把"谁释放"做成接口的一部分：调用方必须传 `release`，
 * 三条早退分支里各调一次，而不是在 store 里散着写。
 *
 * 返回两种结局：
 *   · handled   —— 命令已经执行完（改状态/加消息），调用方释放本轮并返回
 *   · rewritten —— 把命令改写成一条普通消息（快捷提示词 / Skill 注入），继续往下走
 */

export interface SlashApi {
  activeConversation(): AgentConversation | null
  createConversation(): AgentConversation
  setMessages(convId: string, update: (messages: AgentMessage[]) => AgentMessage[]): void
  appendMessage(convId: string, message: AgentMessage): void
  /** 结束"本轮占用"，三条早退分支必须调用 */
  release(): void
  newId(): string
}

export type SlashOutcome =
  | { kind: 'handled' }
  | { kind: 'rewritten'; content: string }

export function applySlashCommand(raw: string, api: SlashApi): SlashOutcome {
  const text = raw.trim()
  if (!text.startsWith('/')) return { kind: 'rewritten', content: raw }

  const { command, args } = parseSlashCommand(text)
  if (!command) return { kind: 'rewritten', content: raw }
  const pass = (content: string): SlashOutcome => ({ kind: 'rewritten', content })

  switch (command.id) {
    case 'clear': {
      const conv = api.activeConversation()
      if (conv) api.setMessages(conv.id, () => [])
      api.release()
      return { kind: 'handled' }
    }

    case 'new': {
      api.createConversation()
      api.release()
      return { kind: 'handled' }
    }

    case 'help': {
      const conv = api.activeConversation() ?? api.createConversation()
      api.appendMessage(conv.id, {
        id: api.newId(),
        role: 'assistant',
        content: buildHelpText(),
        createdAt: Date.now(),
      })
      api.release()
      return { kind: 'handled' }
    }

    /* 三个快捷指令只是把草稿换成完整提示词，仍按普通消息发给引擎 */
    case 'check': return pass(QUICK_PROMPTS.check)
    case 'next': return pass(QUICK_PROMPTS.next)
    case 'audit': return pass(QUICK_PROMPTS.audit)

    /* /status 不拦截：让模型自己调 read_project_state 并汇报 */
    case 'status': return pass(raw)

    default: {
      if (command.origin === 'skill' && command.skill) {
        const body = args
          ? command.skill.body.replace(/\$\{args\}/g, args).replace(/\$1/g, args)
          : command.skill.body
        const label = command.skill.descriptor.label
        return pass(`[用户使用了 Skill: ${label}]\n\n用户输入: ${args || '(无额外参数)'}\n\n---\n\n${body}`)
      }
      return pass(raw)
    }
  }
}
