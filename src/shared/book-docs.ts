/**
 * book-docs —— 「小说资料」里每一份人可读、AI 会读的文档，唯一一张表。
 *
 * 为什么要有这张表
 *   以前 世界观 / 人物库 / 章节摘要 / 卷纲 四个名字散在四个地方——
 *   MaterialsPane 的行、ProjectDocEditor 的 DOC_NAMES、EditorArea 的 switch、
 *   EditorTab 的类型联合。加一份「大纲」等于改四处，漏一处就出「行能点、打开是空的」。
 *   实测漏的还不止两份：大纲、细纲、伏笔、文风记忆、角色语气档案、素材库、创作罗盘
 *   都在 小说资料/ 里、写章时真的被注入，界面上却一个都看不见。
 *
 * 这里的口径只有一条：**写章会读它，或者建书就生成、作家该改它**。
 *   不满足这条的（章节摘要_精简 这种衍生物、名字表 这种已在设置里有的）
 *   一律不进表——资料页不是文件夹列表，是「这本书被 AI 读什么」的白箱。
 */

export type BookDocName =
  | '世界观' | '人物库' | '素材库' | '创作罗盘'
  | '全书大纲' | '卷纲' | '细纲'
  | '章节摘要' | '伏笔'
  | '文风记忆' | '角色语气档案'

export type BookDocGroup = '设定与意图' | '规划' | '进度与账本' | '声音'

export interface BookDocDef {
  /** 界面上显示的名字 */
  name: BookDocName
  /** 小说资料/ 下的真实文件名（创作罗盘是英文名，别按显示名拼路径） */
  file: string
  group: BookDocGroup
  /** 悬停说明：它管什么、什么时候被读 */
  hint: string
}

/**
 * 顺序就是写作流程：先定世界，再排大纲，再落细纲，写完记摘要与伏笔，声音贯穿全程。
 * 组内顺序也不要随手调——资料页一周看两次，靠位置记事比靠标题快。
 */
export const BOOK_DOCS: readonly BookDocDef[] = [
  { name: '世界观', file: '世界观.md', group: '设定与意图', hint: '世界怎么运转：地理、势力、规则；金手指写在「## 金手指设定」。写章时全文注入（上限 3500 字）' },
  { name: '人物库', file: '人物库.md', group: '设定与意图', hint: '谁是谁、现在什么状态。写章时按本章出场角色装配，不整本塞' },
  { name: '素材库', file: '素材库.md', group: '设定与意图', hint: '你亲手填的专属细节——只有你会这样写的那些东西。写章时注入 800 字' },
  { name: '创作罗盘', file: 'author_intent.md', group: '设定与意图', hint: '这本书的北极星：长期承诺与底线。写章时注入 1200 字，防越写越偏' },

  { name: '全书大纲', file: '大纲.md', group: '规划', hint: '整本书的骨架与分卷节奏。细纲从它往下拆' },
  { name: '卷纲', file: '卷纲.md', group: '规划', hint: '每卷写什么、第几章到第几章、高潮在哪' },
  { name: '细纲', file: '细纲.md', group: '规划', hint: '第 N 章的施工图：写章时严格执行，缺这一章会直接报错' },

  { name: '章节摘要', file: '章节摘要.md', group: '进度与账本', hint: '前情：每章一句话，写下一章时兜底' },
  { name: '伏笔', file: '伏笔.md', group: '进度与账本', hint: '埋了什么、该哪章回收。写章前自动提醒该收没收的' },

  { name: '文风记忆', file: '文风记忆.md', group: '声音', hint: '你确认过的写法偏好、改稿学到的、优质段落。写章时注入（上限 6000 字），决定「怎么读起来像你」' },
  { name: '角色语气档案', file: '角色语气档案.md', group: '声音', hint: '每个角色怎么说话（从已写章节统计）。写章时注入（约 800 字）；AI 味头号来源是所有人一个口气' },
] as const

export const BOOK_DOC_GROUPS: readonly BookDocGroup[] = ['设定与意图', '规划', '进度与账本', '声音']

/** 资料目录名：所有文档都在 <书>/小说资料/ 下，没有例外 */
export const BOOK_DOC_DIR = '小说资料'

/** <书>/小说资料/<file> —— root 用渲染侧的正斜杠形式 */
export function bookDocPath(root: string, doc: BookDocName): string {
  const def = BOOK_DOCS.find(d => d.name === doc)
  if (!def) return ''
  return `${root.replace(/\\/g, '/')}/${BOOK_DOC_DIR}/${def.file}`
}

/** 按显示名取定义 */
export function findBookDoc(name: string): BookDocDef | undefined {
  return BOOK_DOCS.find(d => d.name === name)
}

/**
 * 按绝对路径认文档。必须带 `/小说资料/` 这一段再比文件名——
 * 参考书里同样可能有一本叫「世界观.md」，只比后缀会把别人的书当成本书设定。
 */
export function bookDocByFilePath(filePath: string): BookDocDef | undefined {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase()
  if (!normalized.includes(`/${BOOK_DOC_DIR.toLowerCase()}/`)) return undefined
  return BOOK_DOCS.find(d => normalized.endsWith(`/${d.file.toLowerCase()}`))
}

/** 旧页签类型 → 文档名。历史标签页只存了 type，重新打开时要认得回来 */
export const LEGACY_DOC_TYPES: Readonly<Record<string, BookDocName>> = {
  'world-building': '世界观',
  character: '人物库',
  synopsis: '章节摘要',
  'volume-plan': '卷纲',
  outline: '全书大纲',
}

/**
 * 工具参数里的「文档键」→ 文档名。
 *
 * novel_update_state 收的是 `file=worldbuilding / characters / summary …`，
 * 那是工具的小名，**不是文件路径**。agent 记产物时把它当路径拼到书根下，
 * 就得到 `<书>/worldbuilding` 这种根本不存在的东西，点开必然 ENOENT。
 * 这份表就是小名与真文件的唯一对应，界面和工具都按它认人。
 *
 * 工具侧的那份在 `resources-extra/config/wuqiao/tools/novel-core.js` 的 BOOK_DOCS。
 * 两份必须一致 —— `__tests__/book-docs.test.ts` 直接 require 工具那份对拍：
 * 缺一个键的后果是"工具写成功、界面上那张卡点开是坏的"。
 */
export const BOOK_DOC_TOOL_KEYS: Readonly<Record<string, BookDocName>> = {
  worldbuilding: '世界观',
  characters: '人物库',
  material: '素材库',
  author_intent: '创作罗盘',
  summary: '章节摘要',
  foreshadows: '伏笔',
  style_memory: '文风记忆',
  voice_profile: '角色语气档案',
}

/**
 * 把「文档键 / 文档显示名 / 文件名」解析成真实路径。
 *
 * 传进来的若是真路径（带分隔符或扩展名）就返回 undefined，调用方按原路径处理；
 * 只有那种「一个词、没扩展名」的键才走这里——它一定是工具小名，不可能是文件。
 */
export function resolveBookDocKey(root: string, raw: string): string | undefined {
  const key = (raw || '').trim()
  if (!key || /[/\\]/.test(key) || /\.\w+$/.test(key)) return undefined
  const name = BOOK_DOC_TOOL_KEYS[key]
    ?? BOOK_DOC_TOOL_KEYS[key.toLowerCase()]
    ?? findBookDoc(key)?.name
    ?? BOOK_DOCS.find(d => d.file.replace(/\.md$/, '') === key)?.name
  return name ? bookDocPath(root, name) : undefined
}
