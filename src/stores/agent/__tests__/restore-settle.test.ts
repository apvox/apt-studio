import { describe, expect, it } from 'vitest'

/**
 * 重启读盘时的「在飞状态收口」回归用例。
 *
 * 现场：流式期间每 5s 落盘一次，关窗时最后一份带着 streaming:true / thinking:true /
 * 工具 running。续轮的循环是进程本地的，重启后没有东西会接着跑 —— 原样读回，
 * 界面就永远停在「思考中」+ 转圈实机复现，截图里整片步骤都在转）。
 *
 * 口径钉在 settleMessagesOnLoad 上：只降级不删内容；没有在飞状态的消息引用不变。
 */
const mem = new Map<string, string>()
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
  },
})
if (!('window' in globalThis)) Object.assign(globalThis, { window: {} })

const { settleMessagesOnLoad } = await import('../persist')
import type { AgentMessage } from '../types'

function assistant(over: Partial<AgentMessage> = {}): AgentMessage {
  return { id: 'a1', role: 'assistant', content: '', createdAt: 1, ...over }
}

describe('settleMessagesOnLoad —— 重启后不留在飞状态', () => {
  it('streaming / thinking 清掉，打上 interrupted，在飞步骤标「已中断」', () => {
    const input = [assistant({
      content: '写到一半',
      streaming: true,
      thinking: true,
      activity: '正在写第 3 章',
      toolCalls: [
        { id: 't1', toolName: 'read_file', arguments: {}, status: 'running' },
        { id: 't2', toolName: 'edit_file', arguments: {}, status: 'completed' },
      ],
    })]

    const out = settleMessagesOnLoad(input)
    const m = out[0]

    expect(m.streaming).toBe(false)
    expect(m.thinking).toBe(false)
    expect(m.activity).toBe('')
    expect(m.interrupted).toBe(true)
    // 正文一个字都不少
    expect(m.content).toBe('写到一半')
    expect(m.toolCalls?.[0].status).toBe('interrupted')
    expect(m.toolCalls?.[1].status).toBe('completed')
  })

  it('空回复补一条可重试的错误说明（没有正文、没有片段、没有步骤）', () => {
    const out = settleMessagesOnLoad([assistant({ streaming: true })])
    expect(out[0].isError).toBe(true)
    expect(out[0].content).toContain('中断')
    expect(out[0].interrupted).toBe(true)
  })

  it('pending / 等你确认 也算在飞，一并收口', () => {
    const out = settleMessagesOnLoad([assistant({
      content: '有内容',
      toolCalls: [
        { id: 't1', toolName: 'bash', arguments: {}, status: 'pending' },
        { id: 't2', toolName: 'bash', arguments: {}, status: 'waiting_confirm' },
      ],
    })])
    expect(out[0].toolCalls?.map(t => t.status)).toEqual(['interrupted', 'interrupted'])
    // 有内容就不补错误说明
    expect(out[0].isError).toBeUndefined()
  })

  it('压缩跑到一半的条目标成 interrupted，不留「正在压缩上下文…」', () => {
    const out = settleMessagesOnLoad([assistant({ compaction: { status: 'running' } })])
    expect(out[0].compaction?.status).toBe('interrupted')
  })

  it('没有在飞状态的消息原样返回（引用不变，读盘不触发多余重渲染）', () => {
    const done = assistant({ content: '完成', toolCalls: [{ id: 't1', toolName: 'bash', arguments: {}, status: 'completed' }] })
    const out = settleMessagesOnLoad([done])
    expect(out[0]).toBe(done)
  })
})
