/**
 * novel_humanize —— 第二道工序：只改表达，不改事实
 *
 * 白梦的 "降 AI / 消痕" 是独立一道工序，3 积分/千字。我们一直没有这一道，
 * 一次成稿就是终稿。这个工具补上它：
 *   - 输入：某一章（或一段正文）
 *   - 做法：六条改写动作（拆长句、删比喻、加具体、外化情绪、对话提速、删结尾升华）
 *   - 约束：不许新增人物/事件/设定/伏笔，不许改谁做了什么、时间地点
 *   - 输出：改后的正文 + 前后指标对比；apply=true 时写回（先备份）
 *
 * 用便宜的模型跑就行（默认 review 用途），它改的是表达，不是情节。
 */
import { tool } from '../plugin'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { deepseek, projectDir, chapterDir, chapterWriteFile, writeFileSafe } from './novel-core.js'

const SYSTEM = `你是网文润色编辑。下面是一章草稿。只改表达，不改任何情节、事实、人物、顺序。

必须做的六件事：
1. 拆长句：超过 40 字的句子拆开，多用句号。
2. 删比喻：明喻暗喻能删就删，删不掉换成动作。
3. 加具体：把"一些""很多""很久"换成数字或可验证的细节。
4. 外化情绪：所有"他想/他觉得/他明白"改成动作、对话、生理反应。
5. 对话提速：长对话切短，删掉"他说道""她回答道"这类标签。
6. 删结尾升华：最后一段如果是在总结/感慨/展望，删掉，让最后一句停在动作或对话上。

7. 句长要有起伏：不要把所有句子都拆成短句，全篇均句长别低于 14 字；该长的长（20–30 字），该碎的碎。
禁止新增：新人物、新事件、新设定、新伏笔。
禁止改变：谁做了什么、结果如何、时间地点。

输出：只要改好的正文，不要说明、不要标题。`

function metrics(text: string) {
  const han = (text.match(/[\u4e00-\u9fa5]/g) || []).length
  const sents = text.split(/[。！？…]+/).map((s) => s.trim()).filter(Boolean)
  const lens = sents.map((s) => (s.match(/[\u4e00-\u9fa5]/g) || []).length).filter((n) => n > 0)
  const avg = lens.length ? lens.reduce((a, b) => a + b, 0) / lens.length : 0
  const short = lens.filter((n) => n <= 8).length / (lens.length || 1)
  const paras = text.split(/\n+/).map((s) => s.trim()).filter(Boolean)
  const dlg = paras.filter((p) => /^[“"]/.test(p) || /[”"]$/.test(p)).length
  const sim = ((text.match(/像|似|宛如|如同|好比/g) || []).length / (han / 1000 || 1))
  return {
    汉字: han,
    均句长: +avg.toFixed(1),
    '≤8字占比': Math.round(short * 100) + '%',
    段数: paras.length,
    对话段占比: Math.round((dlg / (paras.length || 1)) * 100) + '%',
    明喻每千字: +sim.toFixed(1),
  }
}

export default tool({
  description:
    '第二道工序：润色一章正文——只改表达（拆长句/删比喻/加具体/外化情绪/对话提速/删升华），' +
    '不许改情节与事实。返回改写稿与前后指标；apply=true 时写回原文件（先备份）。',
  args: {
    chapterNumber: tool.schema.number().optional().describe('要润色的章号；不给就用 text'),
    text: tool.schema.string().optional().describe('直接给正文（不落盘）'),
    apply: tool.schema.boolean().optional().describe('写回 章节内容/第N章.md（默认只返回，不写）'),
  },
  async execute(args) {
    const dir = projectDir()
    let src = ''
    let file = ''
    if (args.text && args.text.trim()) {
      src = args.text.trim()
    } else {
      if (!args.chapterNumber) return '❌ 要么给 chapterNumber，要么给 text。'
      file = chapterWriteFile(args.chapterNumber).file
      if (!fs.existsSync(file)) return `❌ 没有这一章：${file}`
      src = fs.readFileSync(file, 'utf8').trim()
    }
    const before = metrics(src)
    const floor = before.均句长
    // 把实测句长塞进 prompt：模型对"必须 ≥13 字"这种硬数字的服从度，远高于"要起伏"
    const ask = `${src}\n\n【硬约束】原文平均句长 ${floor} 字。改写后的平均句长**不得低于 ${floor} 字**：短句不要拆，必要时把相邻的两三个短句合成 20–30 字的长句。宁可少改，不许越改越碎。`
    let text = (await deepseek({ system: SYSTEM, prompt: ask, maxTokens: 4096, temperature: 0.3, purpose: 'review' }) || '').trim()
    if (!text) return '❌ 模型返回空，没写成。'
    let after = metrics(text)
    // 自检：掉到原文 95% 以下就重来一次；还不行就放弃润色（宁可原样交，不许越改越碎）
    if (after.均句长 < floor * 0.95) {
      text = (await deepseek({
        system: SYSTEM,
        prompt: `${src}\n\n【上一次改写被否决】上一版平均句长掉到了 ${after.均句长} 字，比原文 ${floor} 字更碎。重来：**先合并**，把相邻短句并成 20–30 字的长句，再做其它五项修改。均句长必须 ≥ ${floor}。`,
        maxTokens: 4096,
        temperature: 0.3,
        purpose: 'review',
      }) || '').trim()
      after = metrics(text)
      if (!text || after.均句长 < floor * 0.95) {
        return JSON.stringify({
          结论: '放弃润色：两版都比原文更碎，已保留原稿',
          原文均句长: floor,
          尝试: [after.均句长],
          正文: src,
        }, null, 2)
      }
    }

    if (args.apply && file) {
      const bak = path.join(dir, '章节内容', '.backup')
      fs.mkdirSync(bak, { recursive: true })
      /* 备份命名要和 saveChapter 同一口径（第N章-时间戳-4位随机），否则
         novel_restore 的列表正则认不出「润色前」这份，原稿等于找不回来。 */
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const uniq = Math.random().toString(36).slice(2, 6)
      fs.copyFileSync(file, path.join(bak, `第${args.chapterNumber}章-${ts}-${uniq}.md`))
      writeFileSafe(file, text + '\n')
    }

    return JSON.stringify(
      {
        结论: args.apply && file ? '已写回（原稿已备份）' : '只返回，未写回',
        前后对比: { 前: before, 后: after },
        正文: text,
      },
      null,
      2,
    )
  },
})
