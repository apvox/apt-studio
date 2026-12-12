import type { AgentConversation } from './types'

/**
 * 会话标题的推导与去重。
 *
 * 原来是 `content.slice(0, 24)` 一刀切。问题是同一批会话的第一条消息常常共享
 * 一长段前缀（项目简报、版本行、仓库路径），24 字全落在前缀上，历史侧栏就是
 * 一排一模一样的「无巧 1.0 — Windows 桌面写作工具…」，作者根本挑不出要接着
 * 哪一段。
 *
 * 这里做三件事：
 *   1. 去噪：Markdown 标记、代码块、列表符、路径/URL、平台与版本行不参与标题；
 *   2. 取句：优先第一句有信息的句子，句子太长再退到分句，仍然没有才退回原文；
 *   3. 去重：同一份标题被复用时补「（2）」「（3）」，保证列表里能分辨。
 *
 * 只产出字符串，不读不写存储 —— 存量会话的纠正放在 persist.loadConversations。
 */

/** 落盘长度上限（与历史口径一致；界面另按 14 字再截一次） */
export const TITLE_MAX_CHARS = 24

/** 短于这个长度的片段不拿来当标题（"好""继续"这类没有辨识度） */
const TITLE_MIN_CHARS = 6

/** 常见"不能当标题"的段落：路径、URL、纯标签、平台/版本行 */
function isNoise(segment: string): boolean {
  if (!segment) return true
  if (/^(?:[A-Za-z]:\\|\\\\|https?:\/\/|file:\/\/|~\/|\/)/.test(segment)) return true
  /* 只有标签、没有内容："仓库：""书名："——单列出来认不出是哪一次 */
  if (segment.length <= 8 && /^[^：:]{1,8}[：:]?$/.test(segment)) return true
  /* 平台/环境行：Windows 10 / win11 x64 …… */
  if (/\b(?:windows|win10|win11)\b/i.test(segment) && segment.length <= 48) return true
  /* 版本行：无巧 1.0 — ……、v1.0.0 发布…… */
  if (/^.{0,14}\bv?\d+\.\d+(?:\.\d+)?\b/.test(segment) && /[—\-·|]/.test(segment) && segment.length <= 56) return true
  /* 「仓库：E:\…」「路径: /x」这种标签+路径，单看没有辨识度 */
  if (/^[^：:]{1,8}[：:]\s*(?:[A-Za-z]:\\|\\\\|https?:\/\/|~\/)/.test(segment)) return true
  /* 发布标记行：（源码）、源码包 */
  if (/(?:（源码）|\(源码\)|源码包)/.test(segment) && segment.length <= 48) return true
  /* 开场寒暄不承载信息 */
  if (/^(?:你好|您好|嗨|hi|hello|在吗|在不在)$/i.test(segment)) return true
  return false
}

function normalize(raw: string): string {
  return raw
    .replace(/\u200b|\u200c|\u200d|\ufeff/g, '')
    .replace(/\r\n?/g, '\n')
    /* 代码块整段不参与：标题不该是 import 语句。
       先删成对的；剩下的单边围栏说明作者没闭合，其后到结尾按代码处理。 */
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/```[\s\S]*$/g, '\n')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^[>\-*+]\s+/gm, '')
    .replace(/^\d+[.)、]\s+/gm, '')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1')
    /* 只压空格与制表符，**保留换行** —— 换行是分隔"版本行 / 路径行 / 正事"的边界 */
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** 按句读切；语气/换行都算断句，中英文标点一起认 */
function splitSegments(text: string): string[] {
  return text
    .split(/[。！？!?；;\n]+/)
    .map(s => s.trim())
    .filter(Boolean)
}

/** 句子仍然太长（没有句号的长段）时，按逗号/顿号退一层 */
function splitClauses(segment: string): string[] {
  return segment
    .split(/[，,、]+/)
    .map(s => s.trim())
    .filter(Boolean)
}

function codepointLength(text: string): number { return Array.from(text).length }

/** 截到上限，去掉被切出来的尾部标点与空白 */
function clip(text: string, max: number = TITLE_MAX_CHARS): string {
  const clean = text.replace(/[\s，,、：:；;—\-·…]+$/g, '')
  const chars = Array.from(clean)
  if (chars.length <= max) return clean
  return chars.slice(0, max).join('').replace(/[\s，,、：:；;—\-·…]+$/g, '')
}

/**
 * 从一个片段的候选里挑一句。规则是「第一句有信息的」，不是「最像标题的」——
 * 后者会退化成总结，把作者原话改写掉。
 */
function pickCandidate(raw: string): string {
  const text = normalize(raw)
  if (!text) return ''

  const sentences = splitSegments(text)
  for (const sentence of sentences) {
    if (codepointLength(sentence) >= TITLE_MIN_CHARS && !isNoise(sentence)) {
      return clip(sentence)
    }
  }
  /* 整段没有断句（粘贴了一条很长的简报）：先按逗号找分句 */
  for (const sentence of sentences) {
    for (const clause of splitClauses(sentence)) {
      if (codepointLength(clause) >= TITLE_MIN_CHARS && !isNoise(clause)) {
        return clip(clause)
      }
    }
  }
  /* 全是噪声（例如整条消息就是一行版本号）：退回内容本身，但去掉首尾符号 */
  const fallback = sentences[0] || text
  return clip(fallback.replace(/^[—\-·|]+/, '').trim())
}

function withSuffix(base: string, n: number): string {
  const suffix = `（${n}）`
  return clip(base, TITLE_MAX_CHARS - codepointLength(suffix)) + suffix
}

/**
 * 生成一个不撞车的标题。
 * `taken` 传现有会话标题；撞了就补序号，而不是再截一段前缀 ——
 * 同一本书里"继续写下一章"发十次是正常用法，标题允许内容相同，但不能长得一样。
 */
export function deriveConversationTitle(content: string, taken: readonly string[] = []): string {
  const base = pickCandidate(content)
  if (!base) return '新对话'
  if (!taken.includes(base)) return base
  let n = 2
  while (n < 100 && taken.includes(withSuffix(base, n))) n += 1
  return withSuffix(base, n)
}

/** 第一条用户消息的正文（跳过系统消息与空消息） */
function firstUserText(conversation: AgentConversation): string {
  const first = conversation.messages.find(m => m.role === 'user' && String(m.content || '').trim())
  return first ? String(first.content || '') : ''
}

/** 旧口径是否还留在标题上：前 24 字直切，或占位名 */
function looksLegacy(title: string, content: string): boolean {
  if (!title || title === '新对话') return true
  return title === content.slice(0, TITLE_MAX_CHARS)
}

/**
 * 读盘后的存量纠正。
 *
 * 只改 title 字段：id、消息、时间、引擎会话 id 一律不动，重复执行结果不变。
 * 判定「旧口径」用两个信号：还是占位名，或者仍然正好等于首条消息的前 24 字；
 * 作者手改过的标题（如果以后有改名入口）不在此列。
 */
export function normalizeConversationTitles(list: AgentConversation[]): {
  conversations: AgentConversation[]
  changedIds: string[]
} {
  const changedIds: string[] = []
  const kept: AgentConversation[] = []

  for (const conversation of list) {
    const content = firstUserText(conversation)
    if (!content) {
      kept.push(conversation)
      continue
    }
    if (!looksLegacy(conversation.title, content)) {
      kept.push(conversation)
      continue
    }
    const title = deriveConversationTitle(content)
    if (title === conversation.title) {
      kept.push(conversation)
      continue
    }
    changedIds.push(conversation.id)
    kept.push({ ...conversation, title })
  }

  /* 第二遍：旧数据里已经有一排同名标题时，逐条补序号（存量也能分清） */
  const assigned: string[] = []
  const conversations = kept.map(conversation => {
    let title = conversation.title
    if (assigned.includes(title)) {
      title = withSuffix(title, nextFreeSuffix(title, assigned))
    }
    assigned.push(title)
    if (title === conversation.title) return conversation
    if (!changedIds.includes(conversation.id)) changedIds.push(conversation.id)
    return { ...conversation, title }
  })

  return { conversations, changedIds }
}

function nextFreeSuffix(base: string, taken: readonly string[]): number {
  let n = 2
  while (n < 100 && taken.includes(withSuffix(base, n))) n += 1
  return n
}
