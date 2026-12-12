import { tool } from '../plugin'
import fs from 'node:fs'
import path from 'node:path'
import { projectDir, readAnchorConfig } from './novel-core.js'
import { extractMetrics } from './novel-metrics.js'

/**
 * 列出这本书里可以当"语感锚点"的段落，并给出每段的客观指标。
 *
 * ## 为什么需要这个工具
 *
 * 实测：同一套规则、同一条提示，
 * 只换锚点，写出来的句长从 14.2 变 21.6（真人 23.74）、对话占比从 24% 变 29%。
 *
 * **锚点决定语感，规则只做约束。** 所以"改文风"的操作对象是锚点，不是 L0。
 * 但此前锚点是死的（上一章结尾），作家根本不知道自己在学哪段文字。
 *
 * 这个工具把候选摆出来，每段附上句长 / 对话占比 / 破折号密度——
 * 让"换风格"变成挑一段有具体数字的文字，而不是盲改规则。
 */
export default tool({
  description:
    '列出这本书里可当"语感锚点"的段落，并给出每段的句长/对话占比/破折号密度。'
    + '要换文风时先调这个看一眼，再用 novel_set_anchor 指定。'
    + '★ 锚点比规则重要：写出来的句子长短、对白多少，主要看给模型看的那段原文。',
  args: {},
  async execute() {
    let dir: string
    try {
      dir = projectDir()
    } catch {
      return JSON.stringify({ error: '找不到书目录（先用 novel_read_state 确认当前书）' })
    }

    const picked = readAnchorConfig()

    const stat = (text: string) => {
      const m = extractMetrics(text)
      const cn = m.chars || 1
      const dash = ((text.match(/——/g) || []).length / cn) * 10000
      return {
        字数: m.chars,
        句长: +m.avgSent.toFixed(1),
        对话占比: `${m.dialogPct.toFixed(1)}%`,
        破折号每万字: +dash.toFixed(1),
      }
    }

    const seen = new Set<string>()
    const items: Array<{ 路径: string; 来源: string; 当前: boolean } & ReturnType<typeof stat>> = []

    const add = (abs: string, rel: string, source: string) => {
      if (seen.has(abs)) return
      if (items.length >= 12) return
      let text = ''
      try {
        text = fs.readFileSync(abs, 'utf8')
      } catch {
        return
      }
      if (!text.trim()) return
      seen.add(abs)
      items.push({
        路径: rel,
        来源: source,
        当前: picked === rel,
        ...stat(text.slice(0, 3000)),
      })
    }

    add(path.join(dir, '参考文风.md'), '参考文风.md', '参考文风')
    add(path.join(dir, '.wuqiao', 'style-anchor.md'), '.wuqiao/style-anchor.md', '手放锚点')

    const sampleDir = path.join(dir, '风格样本')
    if (fs.existsSync(sampleDir)) {
      for (const f of fs.readdirSync(sampleDir).slice(0, 5)) {
        if (!/\.(md|txt)$/i.test(f)) continue
        add(path.join(sampleDir, f), `风格样本/${f}`, '作家样本')
      }
    }

    // 参考书排在"自己写的章节"前面：那是真人原文，自己写的章节是模型自己的产物。
    // 抄书闭环 = 拆书报告 + 从这里挑一段当锚点 + 写自己的章。
    const refDir = path.join(dir, '参考书')
    if (fs.existsSync(refDir)) {
      for (const f of fs.readdirSync(refDir).slice(0, 3)) {
        if (!/\.(md|txt)$/i.test(f)) continue
        add(path.join(refDir, f), `参考书/${f}`, '参考书（真人原文）')
      }
    }

    const chapDir = path.join(dir, '章节内容')
    if (fs.existsSync(chapDir)) {
      const chaps = fs
        .readdirSync(chapDir)
        .filter(f => /\.(md|txt)$/i.test(f))
        .sort()
      for (const f of chaps.slice(-2)) {
        add(path.join(chapDir, f), `章节内容/${f}`, '自己写的章节')
      }
    }

    return JSON.stringify({
      当前锚点: picked || '（未指定：每章用「上一章结尾原文」400 字，第一章用 参考文风.md）',
      说明:
        '句长/对话占比与真人爆款基线对照：句长 23.7、对话占比 30.0%。'
        + '**挑句长最接近 23.7 的那一段**——真人原文不等于好锚点，短句多的真人段落会把文档带得更碎'
        + '（实测：句长 13.9 的样本当锚点写出来 14.2；句长 21.6 的样本当锚点写出来 21.6）。',
      可选: items,
      怎么换: 'novel_set_anchor { file: "风格样本/xxx.md" }；传空字符串清除，回到默认。',
    })
  },
})
