/**
 * novel_deconstruct — 拆书（对标书拆解报告）
 *
 * 场景：作家手里有一本成绩好的书，想知道它"为什么好"——不是读后感，是结构：
 *   开头怎么勾人、每章推进什么、爽点隔几章一个、人物什么时候出场、钩子分几类。
 * 数据：读一个 txt/md 文件；产出 `<书>/拆书/<文件名>-拆解.md`（纯文件，人可改）。
 * 成本：1 次 LLM（喂样章 + 量具，不是喂全书）。
 *
 * 为什么只喂样章：一本 40 万字的书塞不进 128K，硬塞会把开头挤掉。
 *   拆书要的是"结构规律"，不是"读完每一句"——前 3 章看开局，中间 2 章看节奏，
 *   后 2 章看收尾。量具（句长/对话/破折号/观察密度）对全文算，两样合起来才完整。
 *
 * 这不是"抄书"：报告里只写结构和手法，不搬运原文。真正的仿写是拿报告 + 一段原文当锚点，
 *   用 novel_write_chapter 写自己的东西。
 */
import { tool } from '../plugin'
import fs from 'node:fs'
import path from 'node:path'
import { deepseek, projectDir, rolePrompt, boardAppend, sourceDirs, resolveSourceFile, listSources } from './novel-core.js'

const SYSTEM =
  '你是网文拆书编辑。你只做结构分析，不写读后感、不夸、不复述剧情。' +
  '每条结论都要能对应到具体章节或具体句子，给不出证据的就别写。'
  + (rolePrompt('deconstruct') ? '\n\n' + rolePrompt('deconstruct') : '')

/** 第X章 / 第X回 标题行（允许前面有 # 号、缩进） */
const CH_RE = /^[ \t#]*第[一二三四五六七八九十百零两\d]+[章回节][ \t　]*([^\n]{0,40})$/gm

interface Chapter { no: number; title: string; text: string }

function decode(buf: Buffer): string {
  // 大多数网文 txt 是 UTF-8；Windows 记事本另存的常是 GBK，两种都试。
  const utf8 = buf.toString('utf8')
  if (utf8.includes('\ufffd')) {
    try {
      // TextDecoder('gbk') 在 Node 18+ 自带（iconv 依赖不可靠，不引入）
      return new TextDecoder('gbk').decode(buf)
    } catch { return utf8 }
  }
  return utf8
}

function splitChapters(raw: string): Chapter[] {
  const text = raw.replace(/\r\n/g, '\n')
  const marks: { no: number; title: string; at: number }[] = []
  let i = 0
  const re = new RegExp(CH_RE.source, 'gm')
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    i++
    marks.push({ no: i, title: (m[1] || '').trim(), at: m.index })
  }
  if (marks.length === 0) return [{ no: 1, title: '', text: text.trim() }]
  const out: Chapter[] = []
  for (let k = 0; k < marks.length; k++) {
    const from = marks[k].at
    const to = k + 1 < marks.length ? marks[k + 1].at : text.length
    out.push({ no: marks[k].no, title: marks[k].title, text: text.slice(from, to).trim() })
  }
  return out
}

/** 本地量具（复用 novel-core 的 checkStyle 口径，不另写一套分句） */
function measure(chapters: Chapter[]) {
  const all = chapters.map(c => c.text).join('\n')
  const chars = (all.match(/[\u4e00-\u9fa5]/g) || []).length
  const dash = (all.match(/——/g) || []).length
  const per: { no: number; title: string; chars: number }[] = chapters.map(c => ({
    no: c.no,
    title: c.title,
    chars: (c.text.match(/[\u4e00-\u9fa5]/g) || []).length,
  }))
  return {
    总章数: chapters.length,
    总汉字: chars,
    章均汉字: chapters.length ? Math.round(chars / chapters.length) : 0,
    破折号_每万字: chars ? Number(((dash / chars) * 10000).toFixed(2)) : 0,
    章字数表: per,
  }
}

/** 选样章：前 3 + 中 2 + 后 2（按 maxChapters 收） */
function pickSamples(chapters: Chapter[], max: number): Chapter[] {
  if (chapters.length <= max) return chapters
  const head = chapters.slice(0, 3)
  const mid = chapters.slice(Math.floor(chapters.length / 2) - 1, Math.floor(chapters.length / 2) + 1)
  const tail = chapters.slice(-2)
  const seen = new Set<number>()
  const out: Chapter[] = []
  for (const c of [...head, ...mid, ...tail]) {
    if (seen.has(c.no)) continue
    seen.add(c.no)
    out.push(c)
  }
  return out.slice(0, max)
}

export default tool({
  description:
    '拆书：对一个 txt/md 文件做结构拆解（开局/节奏/爽点/人物/钩子），产出拆解报告。' +
    '不搬运原文，只写结构与手法。报告落到 <书>/拆书/ 下，可手改。',
  args: {
    path: { type: 'string', description: '书文件路径（相对书目录或绝对路径）。省略时扫 参考书/ 下唯一的 txt/md' },
    focus: { type: 'string', description: '全部 / 节奏 / 人物 / 文风 / 爽点（默认 全部）' },
    maxChapters: { type: 'number', description: '最多喂给模型几章（默认 7）' },
  },
  async execute(args: { path?: string; focus?: string; maxChapters?: number }) {
    let file = (args.path || '').trim()
    if (!file) {
      /* 没给路径：从**书源库**里找 —— 先书内 参考书/，再 <书库根>/书源/参考书/。
         两处都只收 txt/md；多于一本就报错列出来，不替作者猜（拆错一本要白烧一次 LLM）。 */
      const cands = [path.join(projectDir(), '参考书'), ...sourceDirs('book')]
      const found: string[] = []
      for (const d of cands) {
        try {
          for (const f of fs.readdirSync(d)) {
            if (/\.(txt|md)$/i.test(f) && !/^(说明|书源说明|readme)/i.test(f)) found.push(path.join(d, f))
          }
        } catch { /* 目录不在 */ }
      }
      if (found.length === 0) {
        throw new Error('没有可拆的书：把整本 txt 放进 书源/参考书/（或 <书>/参考书/），或者直接传 path。')
      }
      if (found.length > 1) {
        throw new Error(`书源库里有 ${found.length} 本，传 path 指定一本：${found.map(f => path.basename(f)).join('、')}`)
      }
      file = found[0]
    } else {
      /* 允许只写书名：绝对路径 / 相对书目录 / 相对书源库 / 书名前缀匹配，四种都认 */
      const resolved = resolveSourceFile(file, 'book')
      if (resolved) file = resolved
      else if (!path.isAbsolute(file)) file = path.join(projectDir(), file)
    }
    if (!fs.existsSync(file)) {
      const avail = listSources('book')
      throw new Error(`文件不存在：${file}${avail.length ? `\n书源库里现在有：${avail.join('、')}` : '\n书源库（书源/参考书/）还是空的'}`)
    }

    const raw = decode(fs.readFileSync(file))
    const chapters = splitChapters(raw)
    const m = measure(chapters)
    const focus = (args.focus || '全部').trim()
    const max = Math.max(3, Math.min(20, Number(args.maxChapters) || 7))
    const samples = pickSamples(chapters, max)

    const sampleText = samples
      .map(c => {
        // 短章（≤3000 字）喂全文——单章短篇被 cut 成 900 字，报告只能写"样本不足"
        const body = c.text.length <= 3000 ? c.text : c.text.slice(0, 900)
        return `【第${c.no}章 ${c.title}】\n${body}`
      })
      .join('\n\n---\n\n')

    const prompt = `拆解这本网文（焦点：${focus}）。已知全书 ${m.总章数} 章、${m.总汉字} 字、章均 ${m.章均汉字} 字、破折号 ${m.破折号_每万字} 个/万字。

下面是样章（前 3 + 中间 2 + 最后 2，每章只给前 900 字）：

${sampleText}

请输出 Markdown，按这些节写（给不出证据的节写"样本不足，未判断"，不要编）：

## 一句话定位
（题材 + 目标读者 + 它靠什么留住人）

## 开局三章
每一章：这一章完成了什么（立设定 / 引爆矛盾 / 给爽点），结尾的钩子是什么类型（信息/危机/悬念/情绪）

## 节奏
- 章均多少字、多少章一个小高潮（从样章推断，标出依据）
- 一章里推进了几件事
- 有没有"水章"的特征（连续两章没有新信息）

## 爽点
- 爽点类型（打脸/升级/获宝/救人/反杀…）
- 间隔（大概几章一个）
- 铺垫方式（提前几章埋、怎么引爆）

## 人物
- 主角：出场方式、第一个动作、身上有什么"不完美"
- 配角：分别承担什么功能（给信息 / 给阻力 / 给情绪）
- 人物出场密度（一章介绍几个新人）

## 钩子库
把样章里的章末钩子归类，每类给一句原文（不超过 20 字）

## 可借鉴的三件事
（具体到"下一章你就这么做"，不要写"要注意人物塑造"这种空话）

## 不要学的地方
（这本书里明显是赶工/降智/重复的地方）

## 量具快照
| 指标 | 这本书 | 真人爆款基线 |
|---|---|---|
| 章均汉字 | ${m.章均汉字} | 2100–2600 |
| 破折号/万字 | ${m.破折号_每万字} | 约 2.9 |
`

    const report = (await deepseek({ system: SYSTEM, prompt, maxTokens: 6000, purpose: 'review' })).trim()

    const outDir = path.join(projectDir(), '拆书')
    fs.mkdirSync(outDir, { recursive: true })
    const base = path.basename(file).replace(/\.[^.]+$/, '')
    const outFile = path.join(outDir, `${base}-拆解.md`)
    fs.writeFileSync(outFile, `# 《${base}》拆解报告\n\n> 焦点：${focus}　样章：${samples.map(c => c.no).join('、')}\n\n${report}\n`, 'utf-8')

    /* 文风单独一份。
       为什么拆出来：报告回答"它写了什么"，文风回答"它怎么写字"——后者才是能拿来仿的东西。
       同类工具也把这一份当独立产物，而且**每一维挂一句原文**：
       只给"平均句长 24 字"作家不知道意味着什么，挂上那句原句他就懂了。 */
    const stylePrompt = `你只做一件事：从下面的样章里提炼"这本书怎么写字"。不是写什么，是怎么写。

只能写你从原文里**指得出来**的；指不出来就写"样本不足，未判断"，不要编。

输出 Markdown，按这几节：

## 句长
（长句多还是短句多；一句话大概几拍）

## 标点
（逗号密不密、破折号/省略号/问号的习惯）

## 对话潜台词
（台词表面说什么、底下在说什么）

## 情绪节奏
（一章里情绪怎么起落）

## 照着写就像它的三条手法
（具体到句子怎么起、怎么收）

每节都必须带一行 原文：「…」，引用不超过 30 字，从下面的样章里原样摘。`

    const style = (await deepseek({
      system: SYSTEM,
      prompt: stylePrompt + '\n\n' + sampleText,
      maxTokens: 2600,
      purpose: 'review',
    })).trim()
    /* 写作约束文风文件是给人看的分析，写章要的是「怎么落笔」。
       把「三条手法」单独抽出来落成 .wuqiao/style-rules.md —— 写章时会被注入，
       从「拆完还得人工誊一遍」变成「拆完下一章就按它写」。 */
    const rulesSection = (() => {
      const i = style.indexOf('## 照着写就像它的三条手法')
      if (i < 0) return ''
      const rest = style.slice(i + 2)
      const j = rest.indexOf('\n## ')
      return (j < 0 ? rest : rest.slice(0, j)).trim()
    })()
    if (rulesSection) {
      const rulesFile = path.join(projectDir(), '.wuqiao', 'style-rules.md')
      try {
        fs.mkdirSync(path.dirname(rulesFile), { recursive: true })
        fs.writeFileSync(rulesFile, `# 本书写法（拆自《${base}》）\n\n> 写章时自动注入，改这里就改下一章的落笔方式。\n\n${rulesSection}\n`, 'utf-8')
      } catch { /* 落不下来不影响拆书本身 */ }
      boardAppend(projectDir(), { from: '拆书', key: 'style', chapter: 0, text: rulesSection.replace(/\s+/g, ' ').slice(0, 300) })
    }
    const styleFile = path.join(outDir, `${base}-文风.md`)
    fs.writeFileSync(styleFile, `# 《${base}》文风
\n> 从第 ${samples.map(c => c.no).join('、')} 章提炼，每一条都挂着原文。\n\n${style}\n`, 'utf-8')

    return JSON.stringify({
      结果: '拆解完成',
      文件: outFile,
      文风文件: styleFile,
      全书: { 章数: m.总章数, 总汉字: m.总汉字, 章均汉字: m.章均汉字, 破折号_每万字: m.破折号_每万字 },
      样章: samples.map(c => `第${c.no}章${c.title ? ' ' + c.title : ''}`),
      报告预览: report.slice(0, 400) + (report.length > 400 ? '…' : ''),
      下一步: '报告和文风都能手改。三条手法已经自动落成 .wuqiao/style-rules.md，下一章会按它落笔；语感还要一段真人原文——把文风文件里某段原文放进 风格样本/，或 novel_set_anchor 指过去。不要直接搬句子。',
    }, null, 2)
  },
})
