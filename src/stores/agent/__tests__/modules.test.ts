import { describe, expect, it, vi } from 'vitest'

/**
 * 拆分出来的纯逻辑模块的回归用例。
 *
 * 这些模块原来都埋在 agent-store 的三千行闭包里，靠手点验证；
 * 搬出来之后可以把"规则"直接钉住：`/goal` 的控制词、`/` 命令的早退释放、
 * 存量统计的清洗口径、片段合并、会话重建时的上下文摘录。
 *
 * node 环境下先垫上 localStorage —— 持久化模块在运行时依赖它，但读失败会走默认值。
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

const { parseGoalInput, goalPhaseLabel } = await import('../../../components/panels/agent/goal-command')
const { applySlashCommand } = await import('../slash-commands')
const { appendPart, cutMessagesFrom, logRoundEnd } = await import('../message-utils')
const { buildContextRecap } = await import('../context-blocks')
const {
  loadConversations, saveConversations, sanitizeStats, disarmGoalOnLoad, loadBusyEnter,
} = await import('../persist')

describe('parseGoalInput', () => {
  it('控制词必须整词相等，带后缀的目标会被当成目标本身', () => {
    expect(parseGoalInput('/goal pause')).toEqual({ type: 'pause' })
    expect(parseGoalInput('/goal pause after verification')).toEqual({
      type: 'create',
      text: 'pause after verification',
    })
    expect(parseGoalInput('/goal resume')).toEqual({ type: 'resume' })
    expect(parseGoalInput('/goal clear')).toEqual({ type: 'clear' })
  })

  it('裸 /goal 是查询，单独的 edit 只提示用法', () => {
    expect(parseGoalInput('/goal')).toEqual({ type: 'report' })
    expect(parseGoalInput('/goal   ')).toEqual({ type: 'report' })
    expect(parseGoalInput('/goal edit')).toEqual({ type: 'edit-usage' })
    expect(parseGoalInput('/goal edit   ')).toEqual({ type: 'edit-usage' })
    expect(parseGoalInput('/goal edit 新目标')).toEqual({ type: 'edit', text: '新目标' })
  })

  it('不是 /goal 就不接管', () => {
    expect(parseGoalInput('把第三章重写一遍')).toEqual({ type: 'none' })
    expect(parseGoalInput('/goalkeeper')).toEqual({ type: 'none' })
  })

  it('状态标签覆盖四态，blocked 不会掉进「已完成」', () => {
    expect(goalPhaseLabel({ status: 'active' })).toBe('进行中')
    expect(goalPhaseLabel({ status: 'paused' })).toBe('已暂停')
    expect(goalPhaseLabel({ status: 'blocked', blockedReason: { code: 'round-limit', message: '轮数用尽' } })).toBe('已阻塞（round-limit）')
    expect(goalPhaseLabel({ status: 'completed' })).toBe('已完成')
  })
})

describe('applySlashCommand', () => {
  function makeApi() {
    const calls: string[] = []
    const conv = { id: 'c1', title: 't', messages: [], createdAt: 0, updatedAt: 0, modelId: null }
    return {
      calls,
      api: {
        activeConversation: () => conv as never,
        createConversation: () => { calls.push('create'); return { ...conv, id: 'c2' } as never },
        setMessages: (id: string, update: (m: never[]) => never[]) => {
          calls.push(`set:${id}`)
          void update([])
        },
        appendMessage: (id: string, msg: { role: string; content: string }) => {
          calls.push(`append:${id}:${msg.role}`)
        },
        release: () => { calls.push('release') },
        newId: () => 'id-1',
      },
    }
  }

  it('clear 清空消息并释放本轮占用', () => {
    const { api, calls } = makeApi()
    expect(applySlashCommand('/clear', api).kind).toBe('handled')
    expect(calls).toEqual(['set:c1', 'release'])
  })

  it('new 建新会话并释放', () => {
    const { api, calls } = makeApi()
    expect(applySlashCommand('/new', api).kind).toBe('handled')
    expect(calls).toEqual(['create', 'release'])
  })

  it('help 追加一条助手消息并释放', () => {
    const { api, calls } = makeApi()
    expect(applySlashCommand('/help', api).kind).toBe('handled')
    expect(calls).toContain('append:c1:assistant')
    expect(calls).toContain('release')
  })

  it('快捷指令改写成提示词，且不释放（要继续走发送）', async () => {
    const { api, calls } = makeApi()
    const out = applySlashCommand('/next', api)
    expect(out.kind).toBe('rewritten')
    if (out.kind === 'rewritten') expect(out.content.length).toBeGreaterThan(20)
    expect(calls).not.toContain('release')
  })

  it('普通文本与未知命令原样放行', () => {
    const { api } = makeApi()
    expect(applySlashCommand('写第三章', api)).toEqual({ kind: 'rewritten', content: '写第三章' })
    expect(applySlashCommand('/zzz-unknown', api)).toEqual({ kind: 'rewritten', content: '/zzz-unknown' })
  })
})

describe('appendPart', () => {
  it('同类连续合并，换类另起一段', () => {
    let parts = appendPart(undefined, 'text', '你')
    parts = appendPart(parts, 'text', '好')
    expect(parts).toEqual([{ k: 'text', text: '你好' }])

    parts = appendPart(parts, 'think', '想一想')
    parts = appendPart(parts, 'text', '！')
    expect(parts.map(p => p.k)).toEqual(['text', 'think', 'text'])
    expect(parts[0]).toEqual({ k: 'text', text: '你好' })
  })

  it('不改原数组（渲染层可能还在读旧引用）', () => {
    const before = appendPart(undefined, 'text', 'a')
    const after = appendPart(before, 'text', 'b')
    expect(before).toEqual([{ k: 'text', text: 'a' }])
    expect(after).not.toBe(before)
  })
})

describe('buildContextRecap', () => {
  it('没有用户消息就不造背景', () => {
    expect(buildContextRecap([])).toBe('')
    expect(buildContextRecap([{ role: 'assistant', content: '你好' }])).toBe('')
  })

  it('只带最近三条、并标明"这是背景不是新指令"', () => {
    const recap = buildContextRecap([
      { role: 'user', content: '第一句' },
      { role: 'user', content: '第二句' },
      { role: 'user', content: '第三句' },
      { role: 'user', content: '第四句' },
      { role: 'assistant', content: '正在写第二章' },
    ])
    expect(recap).not.toContain('第一句')
    expect(recap).toContain('第二句')
    expect(recap).toContain('第四句')
    expect(recap).toContain('不是新指令')
    expect(recap).toContain('之前你正在处理：正在写第二章')
  })
})

describe('persist', () => {
  it('读回时把进行中的目标降级成已暂停，轮数不动', () => {
    const goal = { text: '写完第三卷', status: 'active' as const, roundsRun: 7, maxRounds: 30, createdAt: 1 }
    expect(disarmGoalOnLoad(goal)).toMatchObject({ status: 'paused', roundsRun: 7 })
    expect(disarmGoalOnLoad({ ...goal, status: 'completed' })?.status).toBe('completed')
  })

  it('缓存命中大于总输入 = 旧代码写出来的错账，整段丢', () => {
    const stats = { rounds: 1, decodeTokens: 0, decodeMs: 0, ttftMs: 0, ttftRounds: 0, steps: 0, inputTokens: 100, cachedTokens: 200, lastInputTokens: 100 }
    expect(sanitizeStats(stats)).toBeUndefined()
  })

  it('缺可选字段只补 0，不整段丢', () => {
    const stats = { rounds: 2, inputTokens: 1000, cachedTokens: 900, lastInputTokens: 500 } as never
    expect(sanitizeStats(stats)).toMatchObject({ rounds: 2, steps: 0, toolMs: 0, decodeMs: 0 })
  })

  it('会话落盘再读回：活跃目标被降级，坏统计数据被清掉', () => {
    mem.clear()
    saveConversations([
      {
        id: 'c1', title: '第一章', messages: [{ id: 'm1', role: 'user', content: '写', createdAt: 0 }],
        createdAt: 1, updatedAt: 2, modelId: null,
        goal: { text: 'g', status: 'active', roundsRun: 3, maxRounds: 10, createdAt: 1 },
        stats: { rounds: 1, decodeTokens: 0, decodeMs: 0, ttftMs: 0, ttftRounds: 0, steps: 0, inputTokens: 10, cachedTokens: 99, lastInputTokens: 10 },
      } as never,
    ])
    const [conv] = loadConversations()
    expect(conv.goal?.status).toBe('paused')
    expect(conv.stats).toBeUndefined()
  })

  it('投递模式只认 steer，其余一律排队', () => {
    mem.set('wuqiao-busy-enter-delivery', 'steer')
    expect(loadBusyEnter()).toBe('steer')
    mem.set('wuqiao-busy-enter-delivery', 'whatever')
    expect(loadBusyEnter()).toBe('queue')
  })
})

describe('cutMessagesFrom', () => {
  const msgs = [{ id: 'u1' }, { id: 'a1' }, { id: 'u2' }, { id: 'a2' }]

  it('从指定消息起连它一起截掉，保留前面', () => {
    expect(cutMessagesFrom(msgs, 'u2').map(m => m.id)).toEqual(['u1', 'a1'])
  })

  it('截第一条 = 清空；找不到就原样返回（绝不误删）', () => {
    expect(cutMessagesFrom(msgs, 'u1')).toEqual([])
    expect(cutMessagesFrom(msgs, 'nope')).toBe(msgs)
  })
})

describe('logRoundEnd', () => {
  it('日志自己出错不能把流程带崩（没有桥时静默）', () => {
    expect(() => logRoundEnd({ convId: 'c1', reason: 'completed' })).not.toThrow()
    const diagLog = vi.fn(() => Promise.resolve({ ok: true }))
    ;(globalThis as { window: { wuqiaoHost?: unknown } }).window.wuqiaoHost = { invoke: diagLog }
    logRoundEnd({ convId: 'abcdef123456', reason: 'error', error: 'boom', contentLength: 3, durationMs: 1500 })
    expect(diagLog).toHaveBeenCalledTimes(1)
    expect(String(diagLog.mock.calls[0])).toContain('端=error')
  })
})
