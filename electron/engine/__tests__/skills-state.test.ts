import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  normalizeDisabled, readSkillsState, writeSkillsState, withEnabled, toggleDisabled, isSkillEnabled,
  stateFilePath,
} from '../skills-state'

/** 临时配置根：每个用例自己建、自己删，不碰真实的 ~/.config/wuqiao */
function tempRoot(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'wuqiao-skills-'))
}

describe('技能开关状态', () => {
  it('脏数据一律清洗掉：空串、路径分隔符、. 与 ..（名字会拼进路径）', () => {
    expect(normalizeDisabled(['a', '', '  ', '../etc', 'x/y', 'z\\w', '.', '..', 42, null])).toEqual(['a'])
  })

  it('文件不存在 / JSON 坏掉时当作全开，不让设置页开不起来', () => {
    const root = tempRoot()
    try {
      expect(readSkillsState(root).disabled).toEqual([])
      writeFileSync(stateFilePath(root), '{ 这不是 json')
      expect(readSkillsState(root).disabled).toEqual([])
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('写读往返保留顺序，重复项被去重', () => {
    const root = tempRoot()
    try {
      writeSkillsState(root, { disabled: ['b', 'a', 'b'] })
      expect(readSkillsState(root).disabled).toEqual(['b', 'a'])
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('开关是幂等的：关两次不会变成两条，开回来就干净', () => {
    let state = { disabled: [] as string[] }
    state = toggleDisabled(state, 'x', false)
    state = toggleDisabled(state, 'x', false)
    expect(state.disabled).toEqual(['x'])
    state = toggleDisabled(state, 'x', true)
    expect(state.disabled).toEqual([])
  })

  it('withEnabled 只加字段，不丢原数据', () => {
    const items = [{ id: 'a', description: '甲' }, { id: 'b', description: '乙' }]
    expect(withEnabled(items, ['b'])).toEqual([
      { id: 'a', description: '甲', enabled: true },
      { id: 'b', description: '乙', enabled: false },
    ])
    expect(isSkillEnabled('a', ['b'])).toBe(true)
  })
})
