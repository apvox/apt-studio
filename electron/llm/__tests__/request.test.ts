import { describe, expect, it } from 'vitest'
import { httpErrorMessage } from '../request'

/**
 * 403 不一定是 key 错：OpenRouter 的“模型在当前地区不可用”也是 403。
 * 原来和 401 共用“鉴权失败”，会把人引到换 key 上。
 */
describe('httpErrorMessage', () => {
  it('401 仍明确指向密钥', () => {
    const msg = httpErrorMessage('OpenAI 兼容接口', 401, '{"error":{"message":"User not found"}}')
    expect(msg).toContain('401')
    expect(msg).toContain('密钥')
  })

  it('403 不再说成鉴权失败，并保留上游原因', () => {
    const body = '{"error":{"message":"This model is not available in your region."}}'
    const msg = httpErrorMessage('OpenAI 兼容接口', 403, body)
    expect(msg).toContain('403')
    expect(msg).not.toContain('鉴权失败')
    expect(msg).toContain('地区')
    expect(msg).toContain('not available in your region')
  })
})
