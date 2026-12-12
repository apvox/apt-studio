import { describe, expect, it, vi } from 'vitest'

/**
 * 400 的回归（引擎侧）：
 * 模型只声明 max、mandatory，旧 toEngineModel 把 xhigh 标成 null，
 * pi 于是把这个模型唯一可用档当成 off，最后发给 OpenRouter 的是
 * reasoning.effort: "off" → 400。这里锁死最终交给 pi 的映射。
 */
vi.mock('../../utils/config-utils', () => ({
  readJsonFile: vi.fn(() => []),
  MODELS_CONFIG_PATH: '',
}))

describe('toEngineModel thinkingLevelMap', () => {
  it('只声明 max 的 OpenRouter 模型：xhigh 映射 max，off 不可用', async () => {
    const { toEngineModel } = await import('../providers')
    const { model } = toEngineModel({
      id: 'test-id',
      name: 'tinsel',
      provider: 'openrouter',
      protocol: 'openai',
      modelName: 'stealth/tinsel-alpha',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'k',
      purposes: [],
      temperature: 0,
      reasoning: { mandatory: true, supported_efforts: ['max'] },
    })
    expect(model.thinkingLevelMap).toEqual({
      off: null,
      minimal: null,
      low: null,
      medium: null,
      high: null,
      xhigh: 'max',
    })
    expect(model.reasoning).toBe(true)
  })
})

describe('toEngineModel：温度与能力上限', () => {
  const base = {
    id: 'test-id',
    name: 'deepseek',
    provider: 'deepseek' as const,
    protocol: 'openai' as const,
    modelName: 'deepseek-chat',
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'k',
    purposes: [],
  }

  it('温度 0 是合法值，必须原样带出去（不是"没填"）', async () => {
    const { toEngineModel } = await import('../providers')
    expect(toEngineModel({ ...base, temperature: 0 }).temperature).toBe(0)
  })

  it('温度没填就是 undefined：不替用户补一个默认值', async () => {
    const { toEngineModel } = await import('../providers')
    const profile = { ...base, temperature: undefined } as unknown as Parameters<typeof toEngineModel>[0]
    expect(toEngineModel(profile).temperature).toBeUndefined()
  })

  it('上下文窗口/输出上限与 resolveModelCapabilities 同源（状态栏和引擎不能各算一套）', async () => {
    const { toEngineModel } = await import('../providers')
    const { resolveModelCapabilities } = await import('../../model-capabilities')
    const profile = { ...base, temperature: 0.8, contextWindow: 200000, maxTokens: 64000 }
    const caps = resolveModelCapabilities(profile)
    const { model } = toEngineModel(profile)
    expect(model.contextWindow).toBe(caps.contextWindow)
    expect(model.maxTokens).toBe(caps.outputLimit)
  })
})
