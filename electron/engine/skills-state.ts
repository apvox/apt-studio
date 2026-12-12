/**
 * 技能的「启用 / 停用」状态与纯逻辑。
 *
 * 为什么不做成"把技能目录挪走"：
 *   · 挪目录会留下两种状态（skills/ 与 skills-disabled/），开关一旦和升级、
 *     同步脚本、用户手动整理撞上，就会出现"我以为关了，它又回来了"；
 *   · 技能正文是用户能改的，挪动等于搬运他的作品。
 * 所以只记一份 id 列表，引擎拼「可用技能」清单时过滤、`skill_read` 时挡回。
 * 结果可逆、可审计、和磁盘结构解耦。
 *
 * 状态文件放在 wuqiao 配置根下（和 skills/ 同级），
 * 它只是一份 JSON，wuqiao 自己不会读，也不会被当成技能。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export interface SkillsState {
  disabled: string[]
}

export function stateFilePath(configRoot: string): string {
  return path.join(configRoot, 'skills-state.json')
}

/**
 * 只收"看起来像技能目录名"的项：不含分隔符、不是 . / ..。
 * 这条清洗不只是洁癖——名字会被拼进路径，脏数据就是路径穿越。
 */
export function normalizeDisabled(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (!name || name === '.' || name === '..') continue
    if (name.includes('/') || name.includes('\\')) continue
    out.add(name)
  }
  return [...out]
}

/** 读状态：文件不存在、坏 JSON、权限失败，一律当作"全开"，绝不让界面开不起来 */
export function readSkillsState(configRoot: string): SkillsState {
  try {
    const raw = JSON.parse(readFileSync(stateFilePath(configRoot), 'utf-8')) as { disabled?: unknown }
    return { disabled: normalizeDisabled(raw?.disabled) }
  } catch {
    return { disabled: [] }
  }
}

export function writeSkillsState(configRoot: string, state: SkillsState): void {
  writeFileSync(
    stateFilePath(configRoot),
    JSON.stringify({ disabled: normalizeDisabled(state.disabled) }, null, 2),
    'utf-8',
  )
}

export function isSkillEnabled(id: string, disabled: readonly string[]): boolean {
  return !disabled.includes(id)
}

/** 给列表补上 enabled —— 界面只认这个字段，不再自己比对两份数据 */
export function withEnabled<T extends { id: string }>(
  items: readonly T[],
  disabled: readonly string[],
): Array<T & { enabled: boolean }> {
  return items.map(item => ({ ...item, enabled: isSkillEnabled(item.id, disabled) }))
}

/** 开关一个技能，返回新状态（幂等；不认识的 id 也照记，避免"开关点了没反应"） */
export function toggleDisabled(state: SkillsState, id: string, enabled: boolean): SkillsState {
  const set = new Set(state.disabled)
  if (enabled) set.delete(id)
  else set.add(id)
  return { disabled: [...set] }
}
