import { describe, expect, it } from 'vitest'
import { engineThinkingLevelMap, getSupportedThinkingLevels } from '../model-utils'

/**
 * 线上 400 的回归：
 * 模型只声明 max、且 mandatory；旧映射把 max 丢了 → pi 认为唯一可用档是 off
 * → OpenRouter 收到 reasoning.effort: "off" → 400（它只认 none）。
 * 这里锁死「max 顶到 xhigh、mandatory 不发 off」。
 */
describe('engineThinkingLevelMap', () => {
  it('只声明 max 的 mandatory 模型：唯一可用档是 xhigh→max，off 不可用', () => {
    const map = engineThinkingLevelMap(
      { mandatory: true, supported_efforts: ['max'] },
      { openRouter: true },
    )
    expect(map).toEqual({
      off: null,
      minimal: null,
      low: null,
      medium: null,
      high: null,
      xhigh: 'max',
    })
    expect(getSupportedThinkingLevels({
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      reasoning: { mandatory: true, supported_efforts: ['max'] },
    })).toEqual(['max'])
  })

  it('非 mandatory 的 OpenRouter 模型，关闭思考发 none，不发 off', () => {
    const map = engineThinkingLevelMap(
      { mandatory: false, supported_efforts: ['low', 'high'] },
      { openRouter: true },
    )
    expect(map.off).toBe('none')
    expect(map.low).toBe('low')
    expect(map.high).toBe('high')
  })

  it('声明 none 等同于界面上的 off', () => {
    expect(getSupportedThinkingLevels({
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      reasoning: { mandatory: false, supported_efforts: ['none'] },
    })).toEqual(['off'])
  })

  it('没有档位声明但 mandatory：按 low/medium/high 兜底，绝不发 off', () => {
    const map = engineThinkingLevelMap({ mandatory: true }, { openRouter: true })
    expect(map.off).toBeNull()
    expect(map.low).toBe('low')
    expect(map.medium).toBe('medium')
    expect(map.high).toBe('high')
  })
})
