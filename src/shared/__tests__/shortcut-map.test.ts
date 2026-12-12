/**
 * 快捷键事实层的单测。
 * 重点不是「函数能跑」，而是几条会被用户当场撞见的边界：
 *   · 只按 Ctrl 不算一个键；
 *   · 复制 / 新建 / 缩放这类内置组合必须被拒绝；
 *   · 两条动作不能占同一个组合；
 *   · 存盘数据里「先改 A 再改 B」的合法顺序，读回来不能被误判成冲突。
 */
import { describe, expect, it } from 'vitest'
import {
 SHORTCUTS,
 bindingError,
 defaultBindings,
 eventToBinding,
 findConflict,
 formatKeys,
 isDefaultBinding,
 matchesBinding,
 sanitizeBindings,
} from '../shortcut-map'

const ev = (over: Partial<Parameters<typeof eventToBinding>[0]>) => ({
 key: 'j', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, ...over,
})

describe('shortcut-map', () => {
  it('默认键位互不重复', () => {
    const d = defaultBindings()
    const ids = SHORTCUTS.map((s) => s.id)
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        expect(findConflict(d, d[ids[j]], ids[i])).toBe(ids[j])
      }
    }
  })

  it('只按修饰键 / 没有 Ctrl 都不算', () => {
    expect(eventToBinding(ev({ key: 'Control', ctrlKey: true }))).toBeNull()
    expect(eventToBinding(ev({ key: 'Shift', ctrlKey: true, shiftKey: true }))).toBeNull()
    expect(eventToBinding(ev({ ctrlKey: false }))).toBeNull()
  })

  it('匹配要求修饰键完全一致', () => {
    const b = { key: 'f', ctrl: true, shift: true, alt: false }
    expect(matchesBinding(ev({ key: 'F', shiftKey: true }), b)).toBe(true)
    expect(matchesBinding(ev({ key: 'f', shiftKey: false }), b)).toBe(false)
    expect(matchesBinding(ev({ key: 'f', shiftKey: true, altKey: true }), b)).toBe(false)
  })

  it('格式化：Ctrl+Shift+F 与反引号', () => {
    expect(formatKeys({ key: 'f', ctrl: true, shift: true, alt: false })).toBe('Ctrl+Shift+F')
    expect(formatKeys({ key: '`', ctrl: true, shift: false, alt: false })).toBe('Ctrl+`')
  })

  it('拒绝占用系统编辑与内置操作', () => {
    expect(bindingError({ key: 'c', ctrl: true, shift: false, alt: false })).not.toBeNull()
    expect(bindingError({ key: 'n', ctrl: true, shift: false, alt: false })).not.toBeNull()
    expect(bindingError({ key: '0', ctrl: true, shift: false, alt: false })).not.toBeNull()
    // 加了 Shift 就不在「裸 Ctrl」保留表里
    expect(bindingError({ key: 'c', ctrl: true, shift: true, alt: false })).toBeNull()
  })

  it('发现重复并指出是谁', () => {
    const d = defaultBindings()
    expect(findConflict(d, { key: 'b', ctrl: true, shift: false, alt: false }, 'toggleAgent'))
      .toBe('toggleSidebar')
    expect(findConflict(d, { key: 'g', ctrl: true, shift: false, alt: false }, 'toggleAgent'))
      .toBeNull()
  })

  it('合法换键：先改左栏、再把助手改到 Ctrl+B，读盘不误伤', () => {
    const saved = {
      ...defaultBindings(),
      toggleSidebar: { key: 'b', ctrl: true, shift: true, alt: false },
      toggleAgent: { key: 'b', ctrl: true, shift: false, alt: false },
    }
    const out = sanitizeBindings(saved)
    expect(out.toggleSidebar).toEqual(saved.toggleSidebar)
    expect(out.toggleAgent).toEqual(saved.toggleAgent)
  })

  it('坏数据：非法、形变、自定义互撞一律退回默认', () => {
    const out = sanitizeBindings({
      toggleAgent: { key: 'c', ctrl: true, shift: false, alt: false }, // 保留键
      toggleSidebar: { key: 'k' }, // 缺字段
      toggleTerminal: { key: 'g', ctrl: true, shift: false, alt: false },
      focusMode: { key: 'g', ctrl: true, shift: false, alt: false }, // 与上一项重复
    })
    expect(out.toggleAgent).toEqual(SHORTCUTS.find((s) => s.id === 'toggleAgent')!.default)
    expect(out.toggleSidebar).toEqual(SHORTCUTS.find((s) => s.id === 'toggleSidebar')!.default)
    expect(out.toggleTerminal.key).toBe('g')
    expect(out.focusMode).toEqual(SHORTCUTS.find((s) => s.id === 'focusMode')!.default)
  })

  it('isDefaultBinding 认得出改过的项', () => {
    expect(isDefaultBinding('toggleAgent', { key: 'j', ctrl: true, shift: false, alt: false })).toBe(true)
    expect(isDefaultBinding('toggleAgent', { key: 'j', ctrl: true, shift: true, alt: false })).toBe(false)
  })
})
