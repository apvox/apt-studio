import { tool } from '../plugin'
import fs from 'node:fs'
import path from 'node:path'
import { projectDir, readAnchorConfig, nextChapterNumber, getChapterPlan } from './novel-core.js'

/**
 * 开写前的闭环检查。
 *
 * ## 为什么需要这个工具
 *
 * 作家写文时常漏步骤：没细纲就开写、人物库空着、伏笔埋了不记账。
 * 漏掉的东西不会立刻报错——它会变成"这一章怎么又换了个说法""这个配角是谁"，
 * 几十章之后才发现前后对不上。
 *
 * 这个工具不写任何东西，只**把缺的东西摆出来**：缺哪项、为什么重要、怎么补。
 * 补不补是作家的事；但"缺了什么"不该靠他自己想起来。
 *
 * ## 设计原则
 *
 * 1. **只报事实，不做判决**。文件短不等于书会写坏——是提示，不是红线。
 * 2. **每条缺失都给"怎么补"**，不给建议等于没报。
 * 3. 措辞按"这项空着会怎样"写，不按"你违反了规则"写。
 */
const CHECKS: { key: string; label: string; file: string; minChars: number; why: string; how: string }[] = [
  {
    key: 'outline',
    label: '大纲',
    file: '小说资料/大纲.md',
    minChars: 100,
    why: '没有大纲，AI 只能凭当前一章的感觉推进，容易写成流水账或原地打转',
    how: '让助手用 novel_plan 出一份：主线一句话 + 三到五个大转折 + 结局方向',
  },
  {
    key: 'world',
    label: '世界观',
    file: '小说资料/世界观.md',
    minChars: 200,
    why: '世界观空着，系统的规则、力量的代价、世界的边界每章都可能变',
    how: '先写三条：这个世界最特别的规则、主角要付的代价、读者最容易记住的一个意象',
  },
  {
    key: 'characters',
    label: '人物库',
    file: '小说资料/人物库.md',
    minChars: 200,
    why: '没有人物库，配角名和性格每章重来一遍，读者记不住谁是谁',
    how: '主角 + 三到五个常驻配角，每人一句"他想要什么 / 他怕什么 / 他说话什么调"',
  },
  {
    key: 'foreshadow',
    label: '伏笔账',
    file: '小说资料/伏笔.md',
    minChars: 40,
    why: '伏笔不记账，埋下去的线会忘，后面要么烂尾要么硬圆',
    how: '每埋一个记一行：埋在第几章、指向什么、打算第几章收',
  },
  {
    key: 'volume',
    label: '卷纲',
    file: '小说资料/卷纲.md',
    minChars: 80,
    why: '没有卷纲，几十章会各走各的方向；写到卷末才发现主线散了，那时已经收不回来了',
    how: '让助手用 novel_plan action=volume 出一份：分几卷、每卷打到哪、章号区间、卷内三到五个节奏点',
  },
  {
    key: 'detail',
    label: '细纲',
    file: '小说资料/细纲.md',
    minChars: 100,
    why: '没有细纲，写章会自由发挥，几百字后偏离主线',
    how: '让助手用 novel_plan action=chapter 按大纲出一章细纲：这一章要发生什么、结尾停在哪',
  },
]

function countChars(file: string): number {
  try {
    return fs.readFileSync(file, 'utf-8').replace(/\s/g, '').length
  } catch { return 0 }
}

/** 本章细纲在不在：识别口径走 core 的 getChapterPlan（五种标题写法都认），不另写章标题正则 */
function hasChapterPlan(dir: string, chapter: number): boolean {
  return getChapterPlan(chapter, dir) !== ''
}

/** 取第 N 章那一节的正文（取不到就回整份细纲，保留旧兜底）；识别口径同 getChapterPlan */
function planSection(dir: string, chapter: number): string {
  const sec = getChapterPlan(chapter, dir)
  if (sec) return sec
  try { return fs.readFileSync(path.join(dir, '小说资料', '细纲.md'), 'utf-8') } catch { return '' }
}

/**
 * 这一章的细纲里，有多少是**机器写完能验的**。
 *
 * 为什么单列：novel_write_chapter 落盘后会跑 redlineCheck（禁用词 / 唯一数字），
 *   但这两把尺子只有在细纲里写了对应字段时才有东西量。
 *   细纲没写 → 机器只能查句法，查不出"这一章说了不该说的"或"该发生的没发生"。
 *   所以这事得在**开写前**说，写完了再说就晚了。
 */
function checkability(plan: string) {
  const has = (re: RegExp) => re.test(plan)
  const ok: string[] = []
  const lacking: string[] = []
  if (has(/推进哪条线[：:]/)) ok.push('推进哪条线'); else lacking.push('推进哪条线')
  if (has(/禁用词[：:]/)) ok.push('禁用词'); else lacking.push('禁用词')
  if (has(/唯一数字[：:]/)) ok.push('唯一数字'); else lacking.push('唯一数字')
  if (has(/对话段数[：:]/)) ok.push('对话段数'); else lacking.push('对话段数')
  return { ok, lacking }
}

export default tool({
  description:
    '开写前的闭环检查：看书里缺什么（大纲/世界观/人物库/伏笔账/卷纲/本章细纲/语感锚点），'
    + '每缺一项都说明"空着会怎样"和"怎么补"。'
    + '★ 开章前先调一次；缺的项用提问的方式让作家补，别自己猜着往下写。',
  args: {
    chapter: tool.schema.number().optional().describe('要检查第几章（默认下一章）'),
  },
  async execute(args) {
    let dir: string
    try {
      dir = projectDir()
    } catch {
      return JSON.stringify({ error: '找不到书目录（先用 novel_read_state 确认当前书）' })
    }

    let chapter: number
    try {
      chapter = typeof args.chapter === 'number' ? args.chapter : nextChapterNumber()
    } catch {
      chapter = 0
    }

    const present: { 项: string; 字数: number }[] = []
    const missing: { 项: string; 为什么重要: string; 怎么补: string }[] = []

    for (const c of CHECKS) {
      const n = countChars(path.join(dir, c.file))
      if (n >= c.minChars) {
        present.push({ 项: c.label, 字数: n })
      } else {
        missing.push({
          项: c.label,
          为什么重要: c.why,
          怎么补: c.how,
          ...(n > 0 ? { 现状: `只有 ${n} 字，少于 ${c.minChars} 字的参考线` } : {}),
        })
      }
    }

    // 本章细纲单独判：细纲文件有内容 ≠ 这一章有细纲
    if (chapter > 0) {
      const planned = hasChapterPlan(dir, chapter)
      const idx = missing.findIndex((m) => m.项 === '细纲')
      if (!planned) {
        if (idx >= 0) {
          missing[idx].现状 = `细纲.md 里没有第 ${chapter} 章`
        } else {
          missing.push({
            项: `第 ${chapter} 章细纲`,
            为什么重要: '这一章没有细纲，写出来会自由发挥',
            怎么补: `让助手用 novel_plan action=chapter chapterNumber=${chapter} 生成`,
          })
        }
      }
    }

    // 语感锚点：没有锚点也没有样本，写出来会向上一章（可能是 AI 写的）收敛
    const anchor = readAnchorConfig()
    const hasSamples = (() => {
      try { return fs.readdirSync(path.join(dir, '风格样本')).some((f) => /\.(md|txt)$/i.test(f)) } catch { return false }
    })()
    const hasAnchorFile = [path.join(dir, '参考文风.md'), path.join(dir, '.wuqiao', 'style-anchor.md')]
      .some((p) => { try { return fs.statSync(p).size > 0 } catch { return false } })
    if (!anchor && !hasSamples && !hasAnchorFile) {
      missing.push({
        项: '语感锚点',
        为什么重要: '实测锚点决定语感：同一套规则，锚点换成人写的原文，句长从 14.2 变成 21.6。'
          + '没有锚点时模型学的是自己写的上一章，越写越像 AI',
        怎么补: '放一段 600–1200 字的真人原文到 书目录/参考文风.md，或用 novel_set_anchor 指定一段',
        当前锚点: '上一章结尾——那是模型自己写的，不是人写的原文',
      })
    } else {
      // 有锚点也要说清是哪一种：作家以为"有锚点"了，其实模型学的还是自己写的上一章。
      //   实测 preflight 只报"缺锚点"时，助手会认为"read_state 给了上一章"= 有锚点，直接往下写。
      const src = anchor
        ? `作家指定（${typeof anchor === 'string' ? anchor : anchor.file}）`
        : hasAnchorFile ? '书目录 参考文风.md' : '风格样本/'
      present.push({ 项: '语感锚点', 字数: 0, 来源: src })
    }

    /* 可检性：细纲里有没有「写完之后机器能量」的那几栏。
     *   advisory 非阻断（这不是缺件，是尺子缺刻度）——但必须摆在助手眼前，
     *   否则它会写完一版、体检全绿、然后交出去。 */
    const checkNotes: string[] = []
    let checkabilityOut: { ok: string[]; lacking: string[] } | null = null
    if (chapter > 0 && hasChapterPlan(dir, chapter)) {
      checkabilityOut = checkability(planSection(dir, chapter))
      for (const k of checkabilityOut.lacking) {
        if (k === '推进哪条线') checkNotes.push('细纲没有「推进哪条线：…」——这一章大概率三线各动一点，哪条都没推')
    else if (k === '禁用词') checkNotes.push('细纲没有「禁用词：…」——正文里出现系统面板/弹窗这类东西，机器查不出来')
        else if (k === '唯一数字') checkNotes.push('细纲没有「唯一数字：…」——正文多写一个数字，机器不会报（读者会算）')
        else if (k === '对话段数') checkNotes.push('细纲没有「对话段数：…」——对话占比低于真人基线时没人提醒')
      }
      if (checkNotes.length) {
        checkNotes.push('补法：让助手用 novel_plan action=chapter 重出这一节，或在 细纲.md 里手动加这几栏（都只要一行）')
      }
    }

    // P2 闭环：缺项时直接把「该问什么」写成 question 的参数。
    //   实测：只在 AGENTS.md 里写"缺的项用提问摆成选项"，模型不照做——它看到"缺"
    //   还是自己往下写。把现成的 questions 摆到它面前，它才问得出来。
    //   格式与问题面板一致：{ questions: [{ id, header, question, options, multi_select }] }。
    const questions: {
      id: string
      header: string
      question: string
      options: { label: string; description?: string }[]
      multi_select?: boolean
    }[] = []

    for (const m of missing) {
      if (m.项 === '语感锚点') {
        questions.push({
          id: 'anchor',
          header: '语感锚点',
          question:
            '这本书还没有人写的原文当锚点。没有的话，模型学的是它自己写的上一章——句子会越来越碎（实测句长 14.2 vs 真人 23.7）。怎么补？',
          options: [
            { label: '我去放一段原文', description: '把 600–1200 字真人原文存成 书目录/参考文风.md，或放进 风格样本/' },
            { label: '让助手从已有章节里挑', description: '用 novel_list_anchors 看候选，再 novel_set_anchor 指定' },
            { label: '先不设，就这样写', description: '能写，但语感会向上一章收敛，后面越写越平' },
          ],
        })
      } else if (m.项.includes('细纲')) {
        questions.push({
          id: 'plan',
          header: '细纲',
          question: `${m.项}还没有。要现在生成，还是先给我一句话方向？`,
          options: [
            { label: '现在生成细纲', description: `novel_plan action=chapter chapterNumber=${chapter || 'N'}` },
            { label: '我给你一句话方向', description: '你说这一章要发生什么，我按它写' },
            { label: '跳过，直接写', description: '会自由发挥，容易跑偏' },
          ],
        })
      } else if (m.项 === '人物库' || m.项 === '世界观') {
        // 这两项合并成一道多选题（一次问清，不连问五轮）
        if (questions.some((q) => q.id === 'world')) continue
        questions.push({
          id: 'world',
          header: '设定',
          question: '世界观 / 人物库里东西不够。要现在补，还是先按现有的写？',
          options: [
            { label: '我先补', description: '补完再写，人物行为和世界规则会更稳' },
            { label: '按现有的写', description: '能写，但容易出现前后不一致' },
          ],
        })
      } else {
        questions.push({
          id: m.项,
          header: m.项,
          question: `${m.项}：${m.为什么重要}。补吗？`,
          options: [
            { label: '我补', description: m.怎么补 },
            { label: '跳过', description: '带着缺的写' },
          ],
        })
      }
    }

    return JSON.stringify({
      书: path.basename(dir),
      检查到第几章: chapter,
      就绪: missing.length === 0,
      缺: missing,
      有: present,
      可检性: checkabilityOut
        ? (checkNotes.length ? checkNotes : '✓ 细纲里写全了机器能验的栏（禁用词/唯一数字/字数/对话段数）')
        : '本章还没有细纲——先出细纲再谈可检性',
      说明: '这些是事实，不是判决。缺的项可以补，也可以带着写——但先知道缺什么。',
      // 缺项时把现成的提问参数给出来：模型可以直接把它填进 question
      建议提问: questions.length ? { questions } : null,
      ...(questions.length ? { 下一步: '调用 question，把上面「建议提问」里的 questions 原样传进去（缺的多时一次问清，不要连问五轮）' } : {}),
    }, null, 2)
  },
})
