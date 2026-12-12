/**
 * 斜杠命令与 @ 提及的解析、检索。
 *
 * 纯函数 + 两张静态表，不碰 React、不碰 IPC，因此可以直接测。
 *
 * 检索只有一条规则：**前缀命中排在前，其次是子串命中**；多关键词按 AND 合并。
 * 打分集中在一处，命令与提及共用同一套排序——两处各写一份的话，同一个查询词
 * 在两个菜单里会排出不同顺序，用户会以为其中一个"搜不到"。
 */

import { FileText, FolderOpen, ListChecks, Network, Users, type LucideIcon } from 'lucide-react'
import { skillRegistry, type LoadedSkill } from './skill-registry'

/**
 * 一条斜杠命令。
 *
 * 三个展示字段分成 id / title / summary，是因为它们的读者不同：
 * id 用来匹配输入与派生工具名，title 进菜单，summary 进菜单的第二行与检索。
 * 一个有名字、又有"显示名"的旧写法会让检索时得在两处兜底，最后两边对不上。
 */
export interface SlashCommand {
  /** 命令名，不带前导 /；技能命令即技能 id */
  id: string
  /** 菜单里显示的名字 */
  title: string
  /** 一句话说明它做什么 */
  summary: string
  /** 命令从哪来：内置表，还是某个技能 */
  origin: 'builtin_command' | 'skill'
  /** origin === 'skill' 时指向技能本身 */
  skill?: LoadedSkill
}

/** 一条 @ 提及。kind 决定插到哪个工具参数，token 是真正传出去的值。 */
export interface MentionTarget {
  kind: 'chapter' | 'character' | 'architecture' | 'file'
  /** 菜单里显示的名字 */
  label: string
  /** 传给工具的值 */
  token: string
  /** 用图标组件而非 emoji：emoji 在深色主题里是彩色噪点 */
  glyph: LucideIcon
}

// ── 内置命令 ────────────────────────────────────────────────

/** 一张以命令 id 为键的表：加一条命令就加一行，顺序即菜单里的显示顺序 */
const BUILTIN_COMMANDS = {
  clear: { title: '清空对话', summary: '清空当前对话历史' },
  new: { title: '新对话', summary: '开始一个新的对话' },
  help: { title: '帮助', summary: '显示可用的命令和功能列表' },
  status: { title: '项目状态', summary: '查看当前项目的状态与进度' },
  check: { title: '开工检查', summary: '读状态与细纲，列缺什么' },
  next: { title: '写下一章', summary: '照细纲写完本章' },
  audit: { title: '体检本章', summary: '列断档、模板腔、重复解释' },
} as const

type BuiltinName = keyof typeof BUILTIN_COMMANDS

const BUILTIN_LIST: SlashCommand[] = (Object.keys(BUILTIN_COMMANDS) as BuiltinName[]).map((id) => ({
  id,
  ...BUILTIN_COMMANDS[id],
  origin: 'builtin_command',
}))

// ── 检索打分 ────────────────────────────────────────────────

/** 分数只用来排序，不对外暴露；前缀命中必然高于子串命中 */
const PREFIX_SCORE = 3
const CONTAINS_SCORE = 2

/**
 * 0 = 不匹配。查询按空白切成若干词，每个词都必须在某一行文本里命中（AND 语义），
 * 总分相加，因此"命中的词更多"天然排在前面。
 */
function matchScore(haystacks: readonly string[], query: string): number {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean)
  // 空查询视为全都匹配，且同分——调用方按原始顺序展示
  if (tokens.length === 0) return 1
  let total = 0
  for (const token of tokens) {
    let best = 0
    for (const raw of haystacks) {
      const hay = raw.toLowerCase()
      if (hay.startsWith(token)) best = Math.max(best, PREFIX_SCORE)
      else if (hay.includes(token)) best = Math.max(best, CONTAINS_SCORE)
    }
    if (best === 0) return 0
    total += best
  }
  return total
}

/** 同分时按原始位置排：分数只决定"谁更相关"，不该让同分项在两次查询间跳来跳去 */
function rank<T>(items: readonly T[], haystacksOf: (item: T) => readonly string[], query: string): T[] {
  const scored: Array<{ item: T; score: number; index: number }> = []
  items.forEach((item, index) => {
    const score = matchScore(haystacksOf(item), query)
    if (score > 0) scored.push({ item, score, index })
  })
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((entry) => entry.item)
}

// ── 斜杠命令 ────────────────────────────────────────────────

/** 内置命令 + 所有允许用户直接调用的 Skill（描述层标了 userFacing === false 的例外） */
export function getAllSlashCommands(): SlashCommand[] {
  const commands: SlashCommand[] = [...BUILTIN_LIST]
  for (const skill of skillRegistry.listAll()) {
    const info = skill.descriptor
    if (info.userFacing === false) continue
    commands.push({
      id: info.id,
      title: info.label,
      summary: info.summary,
      origin: 'skill',
      skill,
    })
  }
  return commands
}

export function searchSlashCommands(query: string): SlashCommand[] {
  return rank(
    getAllSlashCommands(),
    (command) => [command.id, command.title, command.summary],
    query,
  )
}

/**
 * 把 `/name args…` 拆成命令与参数。
 *
 * 手工扫描而不是一条大正则：要判的情况只有三个（有没有前导斜杠、名字在哪结束、
 * 名字里不能出现第二个斜杠），写成状态机比正则表达式更容易一眼核对。
 * 参数保留原始换行与内部空格，只去掉首尾空白。
 *
 * 注意：**名字查不到命令时仍返回参数**，调用方要靠 command === null 判断
 * "这不是命令、按普通消息处理"，而参数本身不做任何改写。
 */
export function parseSlashCommand(input: string): { command: SlashCommand | null; args: string } {
  const text = input.trimStart()
  if (!text.startsWith('/')) return { command: null, args: '' }

  let cursor = 1
  while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1

  const nameStart = cursor
  while (cursor < text.length && !/\s/.test(text[cursor]) && text[cursor] !== '/') cursor += 1
  const name = text.slice(nameStart, cursor)
  // 空名字（只有一个 /）或名字后紧跟另一个斜杠（/a/b）：都不算命令
  if (!name) return { command: null, args: '' }
  if (cursor < text.length && !/\s/.test(text[cursor])) return { command: null, args: '' }

  const args = text.slice(cursor).trim()
  const command = getAllSlashCommands().find((candidate) => candidate.id === name) ?? null
  return { command, args }
}

// ── @ 提及 ──────────────────────────────────────────────────

/** 提及项是固定清单：这些东西的位置由产品决定，不给用户自由输入路径的机会 */
const MENTION_TARGETS: readonly MentionTarget[] = [
  { kind: 'chapter', label: '当前章节', token: 'current_chapter', glyph: FileText },
  { kind: 'chapter', label: '上一章', token: 'prev_chapter', glyph: FileText },
  { kind: 'chapter', label: '本章细纲', token: 'chapter_plan', glyph: ListChecks },
  { kind: 'character', label: '角色卡', token: 'characters', glyph: Users },
  { kind: 'architecture', label: '故事架构', token: 'architecture', glyph: Network },
  { kind: 'file', label: '项目文件', token: 'file', glyph: FolderOpen },
]

/** 复制一份再交出去：调用方拿到的是快照，改它不会污染这份固定清单 */
export function getAllMentionTargets(): MentionTarget[] {
  return MENTION_TARGETS.map((target) => ({ ...target }))
}

export function searchMentionTargets(query: string): MentionTarget[] {
  return rank(MENTION_TARGETS, (target) => [target.label, target.token], query)
}
