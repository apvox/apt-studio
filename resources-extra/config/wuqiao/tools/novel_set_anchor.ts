import { tool } from '../plugin'
import fs from 'node:fs'
import path from 'node:path'
import { projectDir, readAnchorConfig, writeAnchorConfig } from './novel-core.js'

/**
 * 指定"语感锚点"。
 *
 * ## 为什么这是个独立动作
 *
 * 实测：同一套规则、同一条提示，只换锚点，句长 14.2 → 21.6（真人 23.74）。
 * **写出来的文风是锚点给的，不是规则给的。**
 *
 * 作家说"感觉不对 / 太像 AI / 想要另一种味道"时，改 L0 是无效动作；
 * 换锚点才是有效动作。这个工具就是那个动作。
 *
 * 锚点存在 `<书>/.wuqiao/anchor.json`，只影响这本书，不动全局。
 */
export default tool({
  description:
    '指定这本书的"语感锚点"（决定正文读起来像哪段文字的那段原文）。'
    + '作家说"文风不对/太像 AI"时，先 novel_list_anchors 看候选，再用这个指定。'
    + '传空字符串 = 清除，回到默认（每章用上一章结尾）。',
  args: {
    file: tool.schema
      .string()
      .describe('书目录里的文件路径，相对书根（如 风格样本/雨夜.md、参考文风.md）。传空字符串 = 清除。'),
  },
  async execute(args) {
    let dir: string
    try {
      dir = projectDir()
    } catch {
      return JSON.stringify({ ok: false, error: '找不到书目录——先用 novel_read_state 确认当前书' })
    }

    const rel = String(args.file || '').trim()

    if (!rel) {
      const p = path.join(dir, '.wuqiao', 'anchor.json')
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p)
        return JSON.stringify({
          ok: true,
          结果: '已清除锚点指定，回到默认（每章用「上一章结尾原文」400 字，第一章用 参考文风.md）',
        })
      } catch (e: any) {
        return JSON.stringify({ ok: false, error: `清除失败：${e && e.message}` })
      }
    }

    const abs = path.resolve(dir, rel)
    /* 锚点只能指向书目录里的文件：`../../` 能把书外路径写进 anchor.json，
       之后写章会把书外文本当"语感锚点"注入上下文（读穿越）。 */
    const relToBook = path.relative(dir, abs)
    if (!relToBook || relToBook.startsWith('..') || path.isAbsolute(relToBook)) {
      return JSON.stringify({ ok: false, error: `路径越界：${rel} 不在书目录内。只能选书里的文件。` })
    }
    if (!fs.existsSync(abs)) {
      // 给出这个目录里实际有什么，省得模型猜
      const hint: string[] = []
      for (const sub of ['', '风格样本', '章节内容']) {
        const d = path.join(dir, sub)
        if (!fs.existsSync(d)) continue
        try {
          for (const f of fs.readdirSync(d).slice(0, 10)) {
            if (/\.(md|txt)$/i.test(f)) hint.push(sub ? `${sub}/${f}` : f)
          }
        } catch {
          /* 读不了就跳过 */
        }
      }
      return JSON.stringify({
        ok: false,
        error: `文件不存在：${rel}`,
        书目录里实际有的: hint.slice(0, 15),
      })
    }

    let text = ''
    try {
      text = fs.readFileSync(abs, 'utf8')
    } catch (e: any) {
      return JSON.stringify({ ok: false, error: `读不到这个文件：${e && e.message}` })
    }
    if (!text.trim()) {
      return JSON.stringify({ ok: false, error: '这个文件是空的' })
    }

    try {
      const saved = writeAnchorConfig(rel)
      return JSON.stringify({
        ok: true,
        锚点: rel,
        字数: text.trim().length,
        存在: saved,
        生效: '下一章开始用这段当锚（每章都会带上前 1200 字）；第一章也用它。',
        提醒: '锚点只有 1200 字，别放整章；句长/对话占比看 novel_list_anchors 的数字。',
      })
    } catch (e: any) {
      return JSON.stringify({ ok: false, error: `保存失败：${e && e.message}` })
    }
  },
})
