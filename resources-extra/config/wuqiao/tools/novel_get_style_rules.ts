import { tool } from '../plugin'
import { styleRulesL0, styleRulesFull, styleRulesPart } from './novel-core.js'

/**
 * 按需取文风规则。
 *
 * ## 为什么需要这个工具
 *
 * `novel-style` skill 的 description 写着「写章时由 novel_write_chapter 自动强制注入」——
 * 但那条注入走的是 `novel_write_chapter` 里带 `${styleRules()}` 的 prompt，
 * **只在直写模式（不传 text）执行**。助手走接管模式（自己写正文再传 text 落盘），
 * 所以那整份文风规则**从来没进过它的上下文**。
 *
 * 结果：改 novel-style skill、改 forbidden.md、改 good-examples.md —— 效果全部为零。
 *
 * ## 现在的分工
 *
 * · `novel_read_state` 每次返回 **L0 核心**——最不能违反的那几节
 * · 这个工具取**完整版**或**指定部分**——写之前用、或写完自查时用
 *
 * ## 什么时候该调
 *
 * · 准备写正文之前（想看一眼禁词全表 / 好例 / 坏例）
 * · 写完自查（对着禁词表逐条看）
 * · 作家问「文风规则是什么」的时候
 *
 * **不需要每次都调** —— L0 已经在 read_state 里了，这里只补详细部分。
 */
export default tool({
  description:
    '取文风规则（完整版或指定部分：L0核心/禁词全表/好例/坏例/深规则/技能全文）。'
    + '准备写正文前想看详细规则，或写完自查时用。'
    + '★ 日常写章不必调——L0 核心已经随 novel_read_state 一起给你了。',
  args: {
    part: tool.schema
      .string()
      .optional()
      .describe(
        '要哪部分。不传 = 全部（整份很占上下文，慎用）。'
        + '可选：L0=核心规则｜禁词=禁词全表｜'
        + '好例=真人好例｜坏例=必须避开的坏例｜'
        + '深规则=黄金三章/节奏数据/钩子管理/AI味真相｜'
        + 'skill=novel-style 技能全文｜examples=好例+坏例',
      ),
  },
  async execute(args) {
    const part = String(args.part || '').trim()

    const MAP: Record<string, () => string> = {
      L0: () => styleRulesL0(),
      'l0': () => styleRulesL0(),
      核心: () => styleRulesL0(),
      禁词: () => styleRulesPart('forbidden'),
      forbidden: () => styleRulesPart('forbidden'),
      好例: () => styleRulesPart('good'),
      good: () => styleRulesPart('good'),
      坏例: () => styleRulesPart('bad'),
      bad: () => styleRulesPart('bad'),
      '深规则': () => styleRulesPart('deep'),
      deep: () => styleRulesPart('deep'),
      /* 提示词 manifest 的交付口径用这两个别名 */
      skill: () => styleRulesPart('skill'),
      SKILL: () => styleRulesPart('skill'),
      examples: () => styleRulesPart('good') + '\n\n' + styleRulesPart('bad'),
      范例: () => styleRulesPart('good') + '\n\n' + styleRulesPart('bad'),
    }

    if (part) {
      const fn = MAP[part]
      if (!fn) {
        return JSON.stringify({
          error: `不认识的 part: ${part}`,
          可选: ['L0', '禁词', '好例', '坏例', '深规则', 'skill', 'examples', '（不传=全部）'],
        })
      }
      const text = fn()
      return JSON.stringify({
        部分: part,
        长度: text.length,
        内容: text || '（读不到——检查 ~/.config/wuqiao/skills/novel-style/references/ 是否存在）',
      })
    }

    // 不传 = 全部
    const full = styleRulesFull()
    return JSON.stringify({
      说明: '完整文风规则（含 L0 + 禁词全表 + 好例 + 坏例）。日常写章不必调这么多，用 part 参数取具体部分。',
      长度: full.length,
      内容: full,
    })
  },
})
