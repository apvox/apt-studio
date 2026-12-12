import { describe, expect, it, beforeEach } from 'vitest'

/**
 * P1-1 ② 的回归：待答卡是「某一轮」的，切会话必须跟着走，不能挂在别的会话上。
 *
 * 原缺陷：pendingQuestion / pendingPermission / lastUserText 是全局单例，
 * activateConversation 只换 id 不清这些字段；于是 A 会话的提问卡会显示在 B 会话里，
 * 在 B 里作答会把答案回给 A 的引擎轮次。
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

const { pendingMatchesSession } = await import('../pending')
const { useAgentStore } = await import('../../agent-store')

function seedConversation(id: string, sessionId?: string) {
  return {
    id,
    title: id,
    messages: [],
    createdAt: 1,
    updatedAt: 1,
    modelId: null,
    ...(sessionId ? { wuqiaoSessionId: sessionId } : {}),
  }
}

const question = {
  id: 'que_1',
  sessionID: 'ses_a',
  questions: [{ question: '要按哪一版改？' }],
}
const permission = {
  id: 'per_1',
  sessionID: 'ses_a',
  permission: 'novel_write_chapter',
}

describe('pendingMatchesSession', () => {
  it('会话 id 相同时才显示', () => {
    expect(pendingMatchesSession('ses_a', 'ses_a')).toBe(true)
  })

  it('换了会话就不显示（原缺陷：卡片跟着全局状态跑到别的会话）', () => {
    expect(pendingMatchesSession('ses_a', 'ses_b')).toBe(false)
  })

  it('活跃会话还没有引擎 id / 卡片没有 sessionID 时都不显示', () => {
    expect(pendingMatchesSession('ses_a', null)).toBe(false)
    expect(pendingMatchesSession('', 'ses_a')).toBe(false)
  })
})

describe('切会话清残留', () => {
  beforeEach(() => {
    useAgentStore.setState({
      conversations: [seedConversation('c1', 'ses_a'), seedConversation('c2', 'ses_b')],
      activeConversationId: 'c1',
      pendingQuestion: question as never,
      pendingPermission: permission as never,
      pendingFeedback: '回执失败',
      lastUserText: '上一轮的话',
    })
  })

  it('activateConversation 清掉提问/权限/重发文本', () => {
    useAgentStore.getState().activateConversation('c2')
    const s = useAgentStore.getState()
    expect(s.activeConversationId).toBe('c2')
    expect(s.pendingQuestion).toBeNull()
    expect(s.pendingPermission).toBeNull()
    expect(s.pendingFeedback).toBeNull()
    expect(s.lastUserText).toBeNull()
  })

  it('新开对话也清掉（否则新会话继承旧卡片）', () => {
    useAgentStore.getState().openConversation()
    const s = useAgentStore.getState()
    expect(s.pendingQuestion).toBeNull()
    expect(s.pendingPermission).toBeNull()
  })

  it('中止这一轮时卡片作废（引擎侧已按拒绝收尾，界面不能留幽灵卡）', () => {
    useAgentStore.getState().abort()
    const s = useAgentStore.getState()
    expect(s.pendingQuestion).toBeNull()
    expect(s.pendingPermission).toBeNull()
  })

  it('删掉拥有卡片的会话，卡片一起消失', () => {
    useAgentStore.getState().removeConversation('c1')
    const s = useAgentStore.getState()
    expect(s.pendingQuestion).toBeNull()
    expect(s.pendingPermission).toBeNull()
  })

  it('删掉另一个会话不该动当前卡片', () => {
    useAgentStore.getState().removeConversation('c2')
    const s = useAgentStore.getState()
    expect(s.pendingQuestion).not.toBeNull()
  })
})
