import { describe, expect, it } from 'vitest'
import { isReservedDeviceName, sanitizeFileStem } from '../file-name'

describe('导出文件名净化', () => {
  it('Windows 非法字符换下划线', () => {
    expect(sanitizeFileStem('第1章 血月:上')).toBe('第1章 血月_上')
    expect(sanitizeFileStem('a/b\\c?d*e')).toBe('a_b_c_d_e')
  })

  it('保留设备名前加下划线（`CON.md` 落盘会打到空设备上）', () => {
    expect(sanitizeFileStem('CON')).toBe('_CON')
    expect(sanitizeFileStem('con')).toBe('_con')
    expect(sanitizeFileStem('NUL')).toBe('_NUL')
    expect(sanitizeFileStem('COM1')).toBe('_COM1')
    expect(sanitizeFileStem('LPT9')).toBe('_LPT9')
    // 正常名字不能被误伤
    expect(sanitizeFileStem('CONSOLE')).toBe('CONSOLE')
    expect(sanitizeFileStem('第10章')).toBe('第10章')
    expect(sanitizeFileStem('COM10')).toBe('COM10')
  })

  it('结尾的点和空格去掉（系统会吞掉它们，导致同名文件打架）', () => {
    expect(sanitizeFileStem('第1章.')).toBe('第1章')
    expect(sanitizeFileStem('第1章 ... ')).toBe('第1章')
  })

  it('清空后回退到 fallback，绝不返回空串', () => {
    expect(sanitizeFileStem('///', 'export')).toBe('export')
    expect(sanitizeFileStem('   ', 'chapter_3')).toBe('chapter_3')
  })

  it('整名判据看第一个点之前的主干', () => {
    expect(isReservedDeviceName('CON.md')).toBe(true)
    expect(isReservedDeviceName('nul.txt')).toBe(true)
    expect(isReservedDeviceName('第一章.md')).toBe(false)
    expect(isReservedDeviceName('CONSOLE.md')).toBe(false)
  })
})
