import { describe, expect, it } from 'vitest'
import { normalizeModelConfig, providerFromModel, providerGroupKey } from '../provider-config'
import type { ModelConfigFile, ModelProfile, ProviderConfig } from '../ipc-channels'

const model = (over: Partial<ModelProfile> = {}): ModelProfile => ({
  id: 'm1',
  name: 'DeepSeek Chat',
  provider: 'deepseek',
  protocol: 'openai',
  modelName: 'deepseek-chat',
  baseUrl: 'https://api.deepseek.com',
  apiKey: 'sk-test',
  temperature: 0.7,
  purposes: ['generation'],
  ...over,
})

const provider: ProviderConfig = {
  id: 'p1',
  provider: 'deepseek',
  protocol: 'openai',
  baseUrl: 'https://api.deepseek.com',
  apiKey: 'sk-test',
  purposes: ['generation'],
}

const config = (over: Partial<ModelConfigFile> = {}): ModelConfigFile => ({
  version: 1,
  providers: [provider],
  models: [model({ providerId: 'p1' })],
  ...over,
})

describe('normalizeModelConfig — models.json 迁移', () => {
  it('旧版平铺数组：按同一端点/key 收成一个提供商，并补 providerId', () => {
    const result = normalizeModelConfig([
      model({ id: 'a' }),
      model({ id: 'b', modelName: 'deepseek-reasoner' }),
    ])
    expect(result.changed).toBe(true)
    expect(result.file.providers).toHaveLength(1)
    expect(result.file.models.map(m => m.providerId)).toEqual([
      result.file.providers[0].id,
      result.file.providers[0].id,
    ])
  })

  it('模型为空但提供商配置还在：原样保留，不丢 URL/key', () => {
    const result = normalizeModelConfig(config({ models: [] }))
    expect(result.changed).toBe(false)
    expect(result.file.providers).toEqual([provider])
  })

  it('模型没有 providerId：按分组键挂回已有提供商，不新建第二个', () => {
    const result = normalizeModelConfig(config({ models: [model()] }))
    expect(result.changed).toBe(true)
    expect(result.file.providers).toHaveLength(1)
    expect(result.file.models[0].providerId).toBe('p1')
  })

  it('providerId 指向不存在的提供商：按分组键挂回，仍保留空提供商', () => {
    const result = normalizeModelConfig(config({
      providers: [
        provider,
        { ...provider, id: 'p2', purposes: ['summary'] },
      ],
      models: [model({ providerId: 'missing' })],
    }))
    expect(result.file.providers).toHaveLength(2)
    expect(result.file.models[0].providerId).toBe('p1')
  })

  it('提供商用途跟着模型并集扩张，不会把空卡丢到别的分节', () => {
    const result = normalizeModelConfig(config({
      providers: [{ ...provider, purposes: ['generation'] }],
      models: [model({ providerId: 'p1', purposes: ['refinement'] })],
    }))
    expect(result.file.providers[0].purposes).toEqual(['generation', 'refinement'])
  })
})

describe('providerFromModel / providerGroupKey', () => {
  it('从模型补出的提供商保留名称、端点和用途', () => {
    const p = providerFromModel(model({ providerLabel: '我的中转', purposes: ['summary'] }), 'p-new')
    expect(p).toMatchObject({
      id: 'p-new',
      providerLabel: '我的中转',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      purposes: ['summary'],
    })
  })

  it('同一个端点 + 同一把 key 的分组键稳定；自定义名优先', () => {
    expect(providerGroupKey(provider)).toBe(providerGroupKey(model()))
    expect(providerGroupKey({ ...provider, providerLabel: '我的中转' })).toBe('我的中转')
  })
})
