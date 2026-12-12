import { describe, expect, it } from 'vitest'
import { formatCapacity, parseCapacity } from '../capacity'

/**
 * 容量换算的契约：K/M 按十进制（1000 / 1_000_000），因为模型目录里的
 * 上下文窗口就是按十进制报的（256K = 256000）。不是 2 的幂 ——
 * 1048576 这种非整百万的数原样显示，不假装成 1M。
 */
describe('formatCapacity', () => {
  it('整百万写成 M', () => {
    expect(formatCapacity(1_000_000)).toBe('1M')
    expect(formatCapacity(2_000_000)).toBe('2M')
  })

  it('整千写成 K', () => {
    expect(formatCapacity(256_000)).toBe('256K')
    expect(formatCapacity(2_000)).toBe('2K')
  })

  it('非整千非整百万原样返回', () => {
    expect(formatCapacity(1_048_576)).toBe('1048576')
    expect(formatCapacity(1234)).toBe('1234')
    expect(formatCapacity(999)).toBe('999')
  })

  it('空值/非正数返回空串（输入框清空态）', () => {
    expect(formatCapacity(undefined)).toBe('')
    expect(formatCapacity(0)).toBe('')
    expect(formatCapacity(-1)).toBe('')
  })
})

describe('parseCapacity', () => {
  it('读 K / M 后缀', () => {
    expect(parseCapacity('256K')).toBe(256_000)
    expect(parseCapacity('1M')).toBe(1_000_000)
    expect(parseCapacity('1024K')).toBe(1_024_000)
  })

  it('读小数', () => {
    expect(parseCapacity('1.5M')).toBe(1_500_000)
    expect(parseCapacity('0.5K')).toBe(500)
  })

  it('大小写与空格宽容', () => {
    expect(parseCapacity(' 512 k ')).toBe(512_000)
    expect(parseCapacity('8m')).toBe(8_000_000)
  })

  it('纯数字按原值', () => {
    expect(parseCapacity('1234')).toBe(1234)
    expect(parseCapacity('1000000')).toBe(1_000_000)
  })

  it('空串与非法输入返回 undefined（不猜）', () => {
    expect(parseCapacity('')).toBeUndefined()
    expect(parseCapacity('   ')).toBeUndefined()
    expect(parseCapacity('abc')).toBeUndefined()
    expect(parseCapacity('K')).toBeUndefined()
    expect(parseCapacity('-3')).toBeUndefined()
    expect(parseCapacity('256KB')).toBeUndefined()
  })

  it('零值不认（写回 0 等于没填）', () => {
    expect(parseCapacity('0K')).toBeUndefined()
    expect(parseCapacity('0')).toBeUndefined()
  })

  it('与格式化互逆（整千/整百万的数）', () => {
    for (const value of [2_000, 256_000, 1_000_000, 2_000_000]) {
      expect(parseCapacity(formatCapacity(value))).toBe(value)
    }
  })
})
