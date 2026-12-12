import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 面板空态切模型的回归。
 *
 * 原缺陷：attachModel 先找会话、找不到就 return，默认模型还没写。
 * 面板还没有会话时选模型，界面看着没反应；下一条会话又继承旧默认。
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

const { useAgentStore } = await import('../../agent-store')
const { useLLMStore } = await import('../../llm-store')
const { host } = await import('../../../services/ipc-client')

const model = {
  id: 'm1',
  name: 'm1',
  provider: 'openai',
  protocol: 'openai',
  modelName: 'm1',
  apiKey: 'k',
  baseUrl: 'https://example.com',
  purposes: ['generation'],
} as never

beforeEach(() => {
  vi.spyOn(host, 'invoke').mockResolvedValue({ success: true } as never)
  useLLMStore.setState({ models: [model], defaultModelId: null, loaded: true })
  useAgentStore.setState({ conversations: [], activeConversationId: null })
})

describe('attachModel', () => {
  it('没有会话时也先把默认模型改掉', () => {
    useAgentStore.getState().attachModel('', 'm1')
    expect(useLLMStore.getState().defaultModelId).toBe('m1')
  })

  it('有会话时同时打会话补丁', () => {
    const conv = {
      id: 'c1', title: 't', messages: [], createdAt: 0, updatedAt: 0, modelId: null,
    }
    useAgentStore.setState({ conversations: [conv], activeConversationId: 'c1' })
    useAgentStore.getState().attachModel('c1', 'm1')
    expect(useAgentStore.getState().conversations[0].modelId).toBe('m1')
  })
})
