/**
 * 技能（`~/.config/wuqiao/skills/<名字>/SKILL.md`）读取。
 * 原生引擎不会自己发现技能目录：这里列出「名字 + 用途」拼进系统提示，并供 `skill_read` 读全文。
 *
 * 加「启用 / 停用」。
 *   停用的技能**不进系统提示**，`skill_read` 也读不到——否则模型会照旧按名字去读，
 *   开关就只是界面上好看。状态读写见 skills-state.ts（纯逻辑，可单测）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  isSkillEnabled, readSkillsState, toggleDisabled, withEnabled, writeSkillsState, type SkillsState,
} from './skills-state'

export interface SkillMeta {
  name: string
  description: string
  dir: string
}

/** 设置页要的一行：给界面用的，和给模型用的 SkillMeta 分开，避免互相将就 */
export interface SkillEntry {
  /** 目录名，开关与删除都用它 */
  id: string
  name: string
  description: string
  enabled: boolean
}

export function skillsRoot(): string {
  return path.join(os.homedir(), '.config', 'wuqiao', 'skills')
}

/** 状态文件和 skills/ 同级（都在 wuqiao 配置根下） */
function configRoot(): string {
  return path.join(os.homedir(), '.config', 'wuqiao')
}

/** 只认 frontmatter 里的 `key: value`，够用即可（不引 YAML 依赖） */
function parseFrontmatter(text: string): Record<string, string> {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  const out: Record<string, string> = {}
  if (!m) return out
  for (const line of m[1].split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i < 0) continue
    const k = line.slice(0, i).trim()
    let v = line.slice(i + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    if (k) out[k] = v
  }
  return out
}

function readState(): SkillsState {
  return readSkillsState(configRoot())
}

/**
 * 引擎自用的底座技能：不列进「设置 → 技能」，也不进系统提示的技能清单。
 *
 * `novel-style` 的正文与 references（禁词表、好例坏例）是 `novel-core` 在写章时
 * **直接读文件注入**的，不经过 skill_read。所以：
 *   · 给它一个开关是假的——关掉开关只会让它从清单消失，注入照旧；
 *   · 列进清单还白占一段上下文（内容已经进了 prompt）。
 * 因此把它当"运行时资源"看待：文件仍在 skills/ 下（读取路径不变），只是不露面。
 */
const ENGINE_OWNED_SKILLS = new Set(['novel-style'])

/** 扫目录拿到全部技能（含停用的），开关状态由状态文件决定 */
export function listSkillEntries(): SkillEntry[] {
  const root = skillsRoot()
  let names: string[] = []
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.'))
      .map(d => d.name)
  } catch { return [] }

  const disabled = readState().disabled
  const entries: Array<Omit<SkillEntry, 'enabled'>> = []
  for (const id of names) {
    if (ENGINE_OWNED_SKILLS.has(id)) continue
    try {
      const text = readFileSync(path.join(root, id, 'SKILL.md'), 'utf-8')
      const fm = parseFrontmatter(text)
      entries.push({ id, name: fm.name || id, description: fm.description || '' })
    } catch { /* 没有 SKILL.md 的目录不算技能 */ }
  }
  return withEnabled(entries, disabled).sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * 只给启用的技能（系统提示与 skill_read 的唯一入口）。
 *
 * 清单里写的名字必须是 `skill_read` **真能解析**的那个：用目录名（id），
 * 不用 frontmatter 的 name。`tomato-platform` 的 frontmatter 写的是「番茄创作」，
 * 照 name 列进提示，模型就会拿「番茄创作」去读，然后 ENOENT——错在清单，不在模型。
 * 中文名放在括号里给它看，不影响调用。
 */
export function listSkills(): SkillMeta[] {
  const root = skillsRoot()
  return listSkillEntries()
    .filter(s => s.enabled)
    .map(s => ({
      name: s.id,
      description: s.name && s.name !== s.id ? `（${s.name}）${s.description}` : s.description,
      dir: path.join(root, s.id),
    }))
}

/**
 * 把「模型或用户给的名字」解析成目录 id：先当目录名，再当 frontmatter 的 name。
 * 后者是为兼容：番茄技能正文里写的是「番茄创作」，历史对话/用户手输都可能用它。
 */
function resolveSkillId(input: string): string | null {
  const name = String(input || '').trim()
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) return null
  try {
    if (statSync(path.join(skillsRoot(), name)).isDirectory()) return name
  } catch { /* 不是目录名，往下找 title */ }
  for (const e of listSkillEntries()) if (e.name === name) return e.id
  return null
}

/** 读技能正文；`file` 只能是技能目录里的相对路径（挡住 ../ 越界） */
export function readSkill(name: string, file?: string): string {
  const root = path.resolve(skillsRoot())
  const id = resolveSkillId(name)
  if (!id) throw new Error(`找不到技能「${String(name || '').trim()}」`)
  if (!isSkillEnabled(id, readState().disabled)) {
    throw new Error(`技能「${id}」已停用：设置 → 技能里可以重新启用`)
  }
  const dir = path.resolve(root, id)

  const rel = (file || '').trim() || 'SKILL.md'
  const target = path.resolve(dir, rel)
  if (!target.startsWith(dir + path.sep)) throw new Error('只能读技能目录里的文件')
  return readFileSync(target, 'utf-8')
}

/** 开 / 关一个技能。返回新的启用状态；技能不存在就报错，别静默成功 */
export function setSkillEnabled(id: string, enabled: boolean): boolean {
  const name = String(id || '').trim()
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    throw new Error('技能名不合法')
  }
  const resolved = resolveSkillId(name)
  if (!resolved) throw new Error(`找不到技能「${name}」`)
  writeSkillsState(configRoot(), toggleDisabled(readState(), resolved, enabled))
  return enabled
}

/** 全部启用（"恢复默认"） */
export function enableAllSkills(): void {
  writeSkillsState(configRoot(), { disabled: [] })
}

/** 系统提示里那一段「可用技能」——名字 + 一句用途，正文靠 skill_read 现取 */
export function skillsIndexPrompt(): string {
  const list = listSkills()
  if (list.length === 0) return ''
  // 用途截断：每轮都重算提示词，描述太长会白白吃掉上下文。
  //   140 字是实测的折中：中文一句话触发描述通常 60–120 字，100 会把「产出什么」切掉半句，
  //   而半句描述比没有描述更误导（模型只看到「当作者想写番茄时使用：给出该平台的节奏」）。
  const clip = (s: string) => (s.length > 140 ? s.slice(0, 140) + '…' : s)
  const lines = list.map(s => `- ${s.name}：${clip(s.description || '（没写用途）')}`)
  return [
    '## 可用技能',
    '作家在设置里写了这些技能（写作方法 / 流程 / 检查清单）。命中对应场景时，**先调用 skill_read 读全文**，再照它做；不要凭名字猜内容。',
    ...lines,
  ].join('\n')
}
