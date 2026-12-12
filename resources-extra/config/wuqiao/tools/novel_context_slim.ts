/**
 * novel_context_slim —— 白梦路径的上下文装配（短、必需、可复现）
 *
 * 为什么单独做一个工具：现在的 novel_read_state 会把大量东西一次塞进去
 * （世界观/时间线/人物全表/摘要/黑板/文风记忆…）。白梦的做法相反——
 * 每轮只给四样：本节大纲、角色卡、上文原文、范例。
 *
 * 这个工具就只装配这四样，**不注入 AGENTS、不注入 L0 全文**，
 * 用来跑 A/B：同一章，一条胖路径、一条瘦路径，比效果。
 *
 * 返回结构固定成四块，方便直接贴进 prompt：
 *   【本节大纲】【角色卡】【上文原文】【语感范例】【禁用句】
 */
import { tool } from '../plugin'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { projectDir, chapterDir, listChapterNumbers, readChapterText, getChapterPlan } from './novel-core.js'

const readSafe = (p: string) => {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return ''
  }
}

/** 取细纲里第 N 章那一节；识别口径走 core 的 getChapterPlan，不另写章标题正则 */
function planSection(dir: string, n: number): string {
  return getChapterPlan(n, dir)
}

/** 角色卡：只取细纲里提名的人物 */
function castCards(dir: string, plan: string): string {
  const text = readSafe(path.join(dir, '小说资料', '人物库.md'))
  if (!text) return ''
  const blocks = text.split(/^##\s+/m).filter(Boolean)
  const picked = blocks.filter((b) => {
    const name = b.split('\n')[0].trim()
    return name && plan.includes(name)
  })
  return picked.map((b) => '## ' + b.trim()).join('\n\n')
}

/** 上一章结尾原文（不是摘要——摘要会把语气磨平） */
function prevTail(n: number, chars = 1200): string {
  if (n <= 1) return ''
  // 用 readChapterText 而不是硬拼 第N章.md：旧书可能是 新书第N章.md / 变体
  const text = readChapterText(n - 1)
  if (!text) return ''
  const t = text.trim()
  return t.length <= chars ? t : t.slice(-chars)
}

/** 一段真人范例（按章号轮换，与 read_state 同源） */
function passage(n: number): string {
  /* 内置 references/passages 已移出发布版（那是别人的版权正文）。
   *   改成两处都在**用户自己的书目录**里找：
   *     ① <书>/风格样本/     —— 与 novel-core.js 的 bookPassages() 同一来源，首选
   *     ② <书>/.wuqiao/passages —— 老习惯目录，兼容保留
   *   都没有就返回空串，由上层给一句怎么补的提示。 */
  const dirs = [
    path.join(projectDir(), '风格样本'),
    path.join(projectDir(), '.wuqiao', 'passages'),
  ]
  for (const dir of dirs) {
    let files: string[] = []
    try {
      files = fs.readdirSync(dir).filter((f) => /\.(md|txt)$/i.test(f)).sort()
    } catch { continue }
    if (!files.length) continue
    const pick = files[(n - 1) % files.length]
    const text = readSafe(path.join(dir, pick)).trim()
    if (text) return text.slice(0, 1800)
  }
  return ''
}

const BANNED = `像淬了毒的钢针一样 / 全场死寂一片 / 空气仿佛凝固 / 瞳孔骤缩 / 嘴角勾起一抹 /
冒寒气 / 死一般的寂静 / 心头一震 / 不由得 / 仿佛整个世界都安静了 /
眼神深邃 / 嘴角微微上扬 / 声音不大却充满威严`

export default tool({
  description:
    '瘦上下文装配：只返回【本节大纲】【角色卡】【上文原文】【语感范例】【禁用句】五块，' +
    '不注入 AGENTS 与 L0 全文。用于"短上下文 + 范例优先"的写法，也用于 A/B 对照。',
  args: {
    chapterNumber: tool.schema.number().optional().describe('章号，默认最后一章 + 1'),
    tailChars: tool.schema.number().optional().describe('上文原文取多少字，默认 1200'),
  },
  async execute(args) {
    const dir = projectDir()
    /* listChapters() 返回的是**文件名**数组，Math.max 会得到 NaN —— 书里只要有
       一章，「默认下一章」就是第 NaN 章。这里一律用数字章号列表。 */
    const chapters = listChapterNumbers()
    const n = args.chapterNumber ?? (chapters.length ? Math.max(...chapters) + 1 : 1)
    const plan = planSection(dir, n)
    if (!plan) return `❌ 细纲里没有第 ${n} 章。先 novel_plan action=chapter chapterNumber=${n}。`
    const cast = castCards(dir, plan)
    const tail = prevTail(n, args.tailChars ?? 1200)
    const sample = passage(n)

    return [
      `【本节大纲】`,
      plan,
      '',
      `【角色卡】`,
      cast || '（细纲里没有提名人物，检查人物库标题是否为 ## 名字）',
      '',
      `【上文原文】`,
      tail || '（这是第一章，没有上文）',
      '',
      `【语感范例】`,
      sample || '（这本书没有「风格样本/」目录。把几段你觉得语感对的文字存成 md/txt 放进去，这里会按章轮换使用。）',
      '',
      `【禁用句（出现即重写）】`,
      BANNED,
      '',
      `【本章要求】第 ${n} 章，视角跟随主视角人物，开场承接上文最后一个动作，章末停在动作或对话上。`,
    ].join('\n')
  },
})
