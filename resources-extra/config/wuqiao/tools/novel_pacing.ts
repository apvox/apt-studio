/**
 * novel_pacing — 节奏体检（网文视角）
 *
 * 新建。补的是「读者会不会追」这一维——
 * 之前 19 条 lint 全在查「写得对不对」（别用模板词/别重复/别缺宾语），
 * 没有一条在查「读者会不会往下翻」。
 *
 * 实测依据（51 章爆款 vs 我们 150 章）：
 *   平均句长  爆款 24.2 / 我们 17.4
 *   短句占比  爆款 36.4% / 我们 51.9%
 *   长句占比  爆款 7.8%  / 我们 1.6%
 *   每段句数  爆款 1.4  / 我们 2.0
 *   对话占比  爆款 29.3% / 我们 21.7%
 *   动作词    爆款 7.2  / 我们 11.3
 * → 我们的句子太短、动作太多、对话太少。而规则一直在要求「更短更碎」。
 *
 * 上面那组数字是**历史记录，别再拿它当基准**（那是当年某次测量的快照）。
 *   现在的基准看 baselines/文风基线.json——带算法版本与汇总口径；来源语料不入库。
 *   两组数不完全一样，因为汇总口径不同；以 JSON 为准。
 *
 * 阶段字数来自 novel-pacing skill 的字数节奏曲线。
 * 只报告，不改文。
 */

import { tool } from '../plugin'
import { listChapterNumbers, readChapterText, splitSentences, extractQuotedSpans } from './novel-core.js'

// 六项爆款基线**从 JSON 读**（tools/baselines/文风基线.json）——不在这里硬编码
//
// 【为什么改】
//   原来这六个数是 直接写死在这的：
//       24.4 / 35.3 / 7.8 / 1.4 / 29.7 / 7.4
//   没留生成脚本、没留语料清单、没留算法。结果：
//     · 我复现不出来（一度以为它错了）
//     · 同一个「对话占比」在仓库里有四个数：29.7（这里）/ 29.3（下面 L229 的文案）/
//       30.3（重算）/ 28.7（我的 Python 脚本）
//     · 它每次说"你偏了多少"，依据都不可查
//
// 【现在】
//   真源 = novel-metrics.js（指标怎么算只在那里定义一次）
//   基线 = baselines/文风基线.json（由 生成文风基线.cjs 算出，仓库只放结果）
//   本文件只读，不自己算。
//
// 【实测：旧常量基本是对的】
//   用同一口径重算：24.35 / 36.01 / 8.10 / 1.46 / 30.32 / 7.14
//   跟旧常量最大差 0.71 —— 差的是精度和汇总方式，不是"错了"。
//   真正错的是我那个 Python 脚本（没过滤 <4 字符的碎片句，短句占比虚高 12 个点）。
//
// 【读不到怎么办】
//   明确报错并让调用方看到"基线不可用"，**不许静默回退到旧常量**——
//   静默回退正是这次要根治的毛病。
import * as fs from 'node:fs'
// 基线路径由 novel-metrics.js 提供（纯 CJS，有 __dirname）。
//   `require` 只有 wuqiao/Bun 那类混合运行时才有；纯 Node ESM 会 ReferenceError，
//   于是整个工具加载失败、节奏体检变成不可用。用 createRequire 两种运行时都能跑。
import { createRequire } from 'node:module'
const requireCjs = createRequire(import.meta.url)
const metricsMod = requireCjs('./novel-metrics.js')
const BASELINE_FILE: string = metricsMod.baselinePath()

type Baseline = {
  generatedAt: string
  algorithm: string
  corpusHash?: string
  corpus?: Array<{ book: string; files: number; han: number }>
  total: { files: number; chapters: number; han: number; sentences: number }
  metrics: {
    avgSent: number
    shortPct: number
    longPct: number
    sentPerPara: number
    dialogPct: number
    actionPerK: number
  }
}

let _baseline: Baseline | null = null
let _baselineError: string | null = null

function loadBaseline(): Baseline | null {
  if (_baseline || _baselineError) return _baseline
  try {
    _baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf-8')) as Baseline
    return _baseline
  } catch (e) {
    _baselineError = '读不到基线文件 ' + BASELINE_FILE + '：' + (e as Error).message +
      '\n→ 跑 `node 生成文风基线.cjs` 重新生成'
    return null
  }
}

/** 取基线值；读不到就抛错（不静默回退） */
function bench(key: keyof Baseline['metrics']): number {
  const b = loadBaseline()
  if (!b) throw new Error(_baselineError || '基线不可用')
  const v = b.metrics[key]
  if (typeof v !== 'number' || !isFinite(v)) {
    throw new Error('基线文件里缺少指标 ' + key + '（基线可能损坏，重跑 生成文风基线.cjs）')
  }
  return v
}

function stageWords(n: number) {
  if (n <= 10) return '开篇期，常规 2000-2500 字/章'
  if (n <= 50) return '发展期，常规 2500-3000 字/章'
  if (n <= 150) return '中盘期，常规 2500-3500 字/章'
  if (n <= 300) return '后期，常规 2500-3000 字/章'
  return '终局，常规 2000-3000 字/章'
}

var HOOK_KINDS = [
  { kind: '悬念类', words: ['是谁', '为什么', '怎么回事', '怎么会', '难道', '到底', '还没', '不知道', '不明白'] },
  { kind: '危机类', words: ['死', '血', '追', '逃', '危险', '杀', '崩', '塌', '断', '裂'] },
  { kind: '反转类', words: ['原来', '竟然', '居然', '没想到', '反而', '其实', '真相'] },
  { kind: '期待类', words: ['明天', '下次', '即将', '就要', '准备', '马上', '终于要'] },
  { kind: '情感类', words: ['哭', '泪', '笑', '疼', '恨', '离开', '回来', '再见', '对不起', '谢谢'] },
  { kind: '信息类', words: ['名字', '名单', '档案', '记录', '写着', '印着', '条', '单'] },
]

function cnLen(s) {
  var m = s.match(/[\u4e00-\u9fa5]/g)
  return m ? m.length : 0
}

function measure(text) {
  // 这里原来是**第二套实现**（跟 novel-metrics.js 几乎逐行重复）。
  //
  // 【为什么要改】
  //   真源建好之后，这个 measure() 还是自己算——等于仓库里同时躺着两份算法。
  //   上一轮我只把"基线"改成了读 JSON，没动这里，所以：
  //     基线是 JSON 算的、实测是 measure() 算的，两边一旦漂移就没人发现。
  //   → 现在直接调真源。**这是"唯一真源"真正成立的时刻**。
  //
  // 【行为有没有变】
  //   novel-metrics.js 的口径就是从这段代码抄过去的（分句/过滤<4字符/段落/对话/动作词
  //   五项逐条对齐），所以**六项原有指标数值完全不变**——这一点可以用
  //   `node 生成文风基线.cjs --check` 和改动前的 book 输出对比验证。
  //
  // 【多了什么】
  //   extractMetrics 会额外返回 mtld / ttrRaw / 五项感官 / explicitSimilePerK，
  //   这里原样返回，调用方（book/chapter 输出）自己决定要不要展示。
  //
  // 【注意】
  //   novel-metrics.js 的 extractMetrics **不剥 markdown 标题行**（它只算指标）；
  //   而原来这里有一句 `body.replace(/^#.*$/gm, '')`。
  //   保留这一步（剥标题是"取正文"的职责，不是指标定义的一部分）。
  const body = text.replace(/^#.*$/gm, '')
  return metricsMod.extractMetrics(body)
}

// 钩子分类口径：同一个断章钩子只算**最后一个命中**的类，不是"命中就都算"
//
//   一次性的爆款语料分析用的是"最后命中"口径（那批 51 章的分析脚本没有入库，
//   现在能复现同一口径的只有这里）。若改成"命中就加"，一章会算出 2-3 类，
//   最大的连续同类统计会跟着变——两套口径下数出来的最大值不一样。
//   阈值 4（连续 4 章同类即报）是照"最后命中"口径定的，所以这里必须对齐。
function guessHook(tail) {
  var last = null
  var lastPos = -1
  for (var i = 0; i < HOOK_KINDS.length; i++) {
    var h = HOOK_KINDS[i]
    for (var j = 0; j < h.words.length; j++) {
      var at = tail.lastIndexOf(h.words[j])
      if (at > lastPos) {
        lastPos = at
        last = h.kind
      }
    }
  }
  return last
}

/** 多类命中版（只用于展示"这一章可能同时有几种"，不参与轮换统计） */
function guessHookAll(tail) {
  var hits = []
  for (var i = 0; i < HOOK_KINDS.length; i++) {
    var h = HOOK_KINDS[i]
    for (var j = 0; j < h.words.length; j++) {
      if (tail.indexOf(h.words[j]) >= 0) {
        hits.push(h.kind)
        break
      }
    }
  }
  return hits
}

function r1(n) {
  return Math.round(n * 10) / 10
}

// 加 r2：小数值用。
//   背景：明喻标记我们只有 0.04/千字，用 r1() 四舍五入成 0，
//   输出里看起来像"一个都没有"，其实是有几个的（只是密度极低）。
//   凡是量级可能 <0.1 的指标（明喻、嗅觉、味觉）都用 r2。
function r2(n) {
  return Math.round(n * 100) / 100
}

export default tool({
  description:
    '节奏体检（网文视角）。查「读者会不会追」：句长/对话占比/动作词密度 vs 爆款基线、章末钩子有没有、上一章钩子有没有被碰、字数是否符合所处阶段。只报告不改文。',
  args: {
    action: tool.schema.enum(['book', 'chapter', 'hooks']).describe('book=全书体检；chapter=单章体检；hooks=逐章看章末钩子'),
    chapterNumber: tool.schema.number().optional().describe('action=chapter 时指定章号，默认最后一章'),
    recent: tool.schema.number().optional().describe('action=hooks 时看最近几章，默认 12'),
  },
  async execute(args) {
    try {
      var action = String((args && args.action) || 'book')

      // 去重：改用 novel-core 的公共函数（原来这里重复实现了 4 遍）
      var nums = listChapterNumbers()
      if (!nums.length) {
        return JSON.stringify({ 结果: '还没有章节', 提示: '先写一章再来体检' }, null, 2)
      }
      function readCh(n) {
        return readChapterText(n)
      }

      var current = nums[nums.length - 1]

      if (action === 'book') {
        // 全书体检改成**逐章算再加权平均**，不再拼成一整段。
        //
        // 【为什么改】
        //   原来：`all += readCh(n)` 把所有章拼成一个字符串 → measure(all)。
        //   问题：拼起来之后，跨章的重复会被算成"词汇重复"。
        //   对句长/短句这些"比值类"指标影响不大（分子分母同比例放大），
        //   但对 **MTLD** 是致命的——MTLD 测的是"多久词汇开始重复"，
        //   150 章拼一起等于一段 22 万字连续文，MTLD 会被压到 94.4；
        //   而逐章算再加权是 96.37。差的那 2 个点是**算法伪影，不是风格**。
        //
        //   而且基线 JSON 就是逐章加权算的（生成文风基线.cjs），
        //   两边的算法必须一样，否则"实测 94.4 vs 爆款 103.2"这个对比不成立。
        //
        // 【顺带】
        //   逐章算还让"字数"更准（不会被拼接处的换行影响）。
        var perChapter = []
        for (var bi = 0; bi < nums.length; bi++) {
          perChapter.push(measure(readCh(nums[bi])))
        }
        var s = metricsMod.aggregateMetrics(perChapter.filter(function (x) { return x != null }))
        if (!s) return JSON.stringify({ 结果: '章节内容为空' }, null, 2)

        var dev = []
        // 基线从 JSON 读（bench() 读不到会抛错，不静默回退）
        var rows = [
          { k: '平均句长', o: s.avgSent, b: bench('avgSent') },
          { k: '短句占比%', o: s.shortPct, b: bench('shortPct') },
          { k: '长句占比%', o: s.longPct, b: bench('longPct') },
          { k: '每段句数', o: s.sentPerPara, b: bench('sentPerPara') },
          { k: '对话占比%', o: s.dialogPct, b: bench('dialogPct') },
          { k: '动作词每千字', o: s.actionPerK, b: bench('actionPerK') },
        ]
        for (var ri = 0; ri < rows.length; ri++) {
          var row = rows[ri]
          var ratio = row.b === 0 ? 0 : Math.abs(row.o - row.b) / row.b
          if (ratio > 0.3) {
            dev.push(row.k + '：我们 ' + r1(row.o) + ' vs 爆款 ' + r1(row.b) + '（差 ' + Math.round(ratio * 100) + '%）')
          }
        }

        var bl = loadBaseline()!
        return JSON.stringify(
          {
            范围: nums.length + ' 章 · ' + s.chars + ' 字',
            当前阶段: stageWords(current),
            实测: {
              平均句长: r1(s.avgSent),
              短句占比: r1(s.shortPct) + '%',
              长句占比: r1(s.longPct) + '%',
              每段句数: r1(s.sentPerPara),
              对话占比: r1(s.dialogPct) + '%',
              动作词每千字: r1(s.actionPerK),
            },
            爆款基线: {
              平均句长: bl.metrics.avgSent,
              短句占比: bl.metrics.shortPct + '%',
              长句占比: bl.metrics.longPct + '%',
              每段句数: bl.metrics.sentPerPara,
              对话占比: bl.metrics.dialogPct + '%',
              动作词每千字: bl.metrics.actionPerK,
              来源: bl.total.chapters + ' 章 / ' + bl.total.han + ' 汉字 · 生成于 ' + bl.generatedAt.slice(0, 10),
              算法: bl.algorithm,
            },
            偏差超过30的项: dev.length ? dev : '（无，各项都在基线 30% 内）',
            // 新增八项（从 文风指纹.py 搬进真源后，这里能直接出）
            扩展维度: {
              词汇丰富度MTLD: r1(s.mtld),
              裸TTR_仅同长可比: r1(s.ttrRaw),
              明喻标记每千字: r2(s.explicitSimilePerK),
              感官分布: {
                视觉: r1(s.sensoryVisual) + '%',
                听觉: r1(s.sensoryAudio) + '%',
                嗅觉: r2(s.sensorySmell) + '%',
                触觉: r1(s.sensoryTouch) + '%',
                味觉: r2(s.sensoryTaste) + '%',
              },
              爆款对照: {
                词汇丰富度MTLD: r1(bl.metrics.mtld),
                明喻标记每千字: r2(bl.metrics.explicitSimilePerK),
                嗅觉: r2(bl.metrics.sensorySmell) + '%',
                味觉: r2(bl.metrics.sensoryTaste) + '%',
              },
            },
            怎么用:
              '这些是体检数字不是判决。偏差大说明和爆款口味不一样，不等于写错。' +
              '★ 句长这一项我们之前一直追求「更短」，实测证明是反的；但也别倒过来硬拉长。' +
              '★ 基线来自 baselines/文风基线.json，要重算跑 生成文风基线.cjs。' +
              '★ 词汇丰富度看 MTLD（长度稳健）；裸 TTR 受长度影响，只跟同长度的自己比。' +
              '★ 明喻标记 ≠ 比喻数量：它只数"像/似/仿佛"这类标记词，隐喻和借喻都测不到。' +
              '★ 感官分布是**用字频率的粗略代理**，不做词性消歧和通感解析，只看趋势不比绝对水平。',
          },
          null,
          2,
        )
      }

      if (action === 'chapter') {
        var cn2 = args && args.chapterNumber ? Number(args.chapterNumber) : current
        var body2 = readCh(cn2)
        if (!body2) return JSON.stringify({ 结果: '第 ' + cn2 + ' 章不存在' }, null, 2)
        var s2 = measure(body2)
        if (!s2) return JSON.stringify({ 结果: '第 ' + cn2 + ' 章为空' }, null, 2)

        var flags = []
        // 这几条提示里的「爆款 X」原来全是硬编码（24.2 / 36.4 / 29.3 / 7.2），
        //   跟常量区那组（24.4 / 35.3 / 29.7 / 7.4）还不一致——同一文件两套数。
        //   现在统一读基线 JSON。
        //   触发阈值（20 / 50 / 25 / 10）**保持原样不动**：那是判断门槛，
        //     改了会改变"什么时候报警"，属于行为变更，不在这次"对齐口径"的范围里。
        if (s2.avgSent < 20) flags.push('平均句长 ' + r1(s2.avgSent) + ' 字，偏短（爆款 ' + r1(bench('avgSent')) + '）')
        if (s2.shortPct > 50) flags.push('短句占 ' + r1(s2.shortPct) + '%，偏多（爆款 ' + r1(bench('shortPct')) + '%）')
        // 改：原阈值写死 25，但 25 这个数没有出处（爆款实测 30.3%，
        //   AI 稿实测 6.7%——差 4.5 倍，是"读着像 AI"最硬的指标）。
        //   改成按基线派生：爆款的七成。基线重算后阈值自动跟着走，不用回来改这个数。
        //   同时 prompts/l0-core.md【对话】条要求"至少两成"，这里 30.3*0.7≈21 与之相容。
        var dialogFloor = bench('dialogPct') * 0.7
        if (s2.dialogPct < dialogFloor) flags.push('对话占 ' + r1(s2.dialogPct) + '%，偏少（爆款 ' + r1(bench('dialogPct')) + '%，L0 要求至少两成）')
        if (s2.actionPerK > 10) flags.push('动作词 ' + r1(s2.actionPerK) + '/千字，偏多（爆款 ' + r1(bench('actionPerK')) + '）')

        var tail = body2.length > 260 ? body2.slice(-260) : body2
        /* guessHook 无命中返回 null —— 这里原来直接 kinds.length，中性章尾会抛
           “Cannot read properties of null”，单章体检整条失败。统一成字符串。 */
        var kinds = guessHook(tail) || ''
        if (!kinds) flags.push('章末读不出钩子——这一章结尾可能是收束或留白')

        return JSON.stringify(
          {
            章号: cn2,
            所处阶段: stageWords(cn2),
            字数: s2.chars,
            指标: {
              平均句长: r1(s2.avgSent),
              短句占比: r1(s2.shortPct) + '%',
              长句占比: r1(s2.longPct) + '%',
              每段句数: r1(s2.sentPerPara),
              对话占比: r1(s2.dialogPct) + '%',
              动作词每千字: r1(s2.actionPerK),
            },
            章末钩子可能是: kinds || '（读不出）',
            提示: flags.length ? flags : '（各项都在合理范围）',
            说明: '钩子类型是关键词猜的会误报，真正判断看这一句读者想不想翻页。',
          },
          null,
          2,
        )
      }

      if (action === 'hooks') {
        var want = args && args.recent ? Number(args.recent) : 12
        var take = Math.min(want, nums.length)
        var target = nums.slice(nums.length - take)
        var report = []
        var notRec = 0
        var noHook = 0

        for (var hi = 0; hi < target.length; hi++) {
          var hn = target[hi]
          var hb = readCh(hn)
          if (!hb) continue
          var htail = hb.length > 260 ? hb.slice(-260) : hb
          var hookOne = guessHook(htail)      // 主类型（取最后命中，轮换统计用这个）
          var hk = guessHookAll(htail)        // 多类（展示用）
          if (!hookOne) noHook++

          var rec = '—'
          if (hi + 1 < target.length) {
            var nb = readCh(target[hi + 1])
            if (nb) {
              var firstThird = nb.slice(0, Math.floor(nb.length / 3))
              var words = htail.match(/[\u4e00-\u9fa5]{2,4}/g) || []
              var last8 = words.slice(Math.max(0, words.length - 8))
              var hits = 0
              for (var wi = 0; wi < last8.length; wi++) {
                if (firstThird.indexOf(last8[wi]) >= 0) hits++
              }
              rec = hits ? '✓ 碰到 ' + hits + ' 个词' : '★ 前三分之一没碰到'
              if (!hits) notRec++
            }
          }

          report.push({
            章: hn,
            钩子可能是: hk.length ? hk.join('／') : '（读不出）',
            主类型: hookOne || '（读不出）',
            下一章前三分之一回收: rec,
            结尾最后50字: htail.slice(-50).trim(),
          })
        }

        return JSON.stringify(
          {
            范围: '最近 ' + target.length + ' 章',
            逐章: report,
            汇总: {
              读不出钩子的章: noHook,
              下一章没碰到的章: notRec,
              连续只设不收警告:
                notRec >= 3
                  ? '★★ 有 ' + notRec + ' 章没碰上一章钩子。连续 3 章只设不收 = 读者失去信任。'
                  : '（没到 3 章，暂时不用担）',
              钩子类型轮换: (function () {
                // 新增。阈值 4 来自 51 章爆款实测：
                //   五本里连续同类最大长度是 3/2/4/2/3，四本 ≤3，只有一本到 4。
                //   → 连续 4 章以内是正常的，超过就该换。
                var runs2 = []
                var cur2 = 1
                for (var ri2 = 1; ri2 < report.length; ri2++) {
                  if (report[ri2]['钩子可能是'] === report[ri2 - 1]['钩子可能是']) {
                    cur2++
                  } else {
                    if (cur2 >= 3) runs2.push(report[ri2 - 1]['钩子可能是'] + '×' + cur2)
                    cur2 = 1
                  }
                }
                if (cur2 >= 3) runs2.push(report[report.length - 1]['主类型'] + '×' + cur2)
                var maxRun2 = 1
                var cr = 1
                for (var k2 = 1; k2 < report.length; k2++) {
                  cr = report[k2]['主类型'] === report[k2 - 1]['主类型'] ? cr + 1 : 1
                  if (cr > maxRun2) maxRun2 = cr
                }
                if (maxRun2 > 4) {
                  return '★ 连续 ' + maxRun2 + ' 章同一类钩子（爆款实测最大 4）。读者会脱敏——换个类型。'
                }
                return '（最大连续 ' + maxRun2 + ' 章，爆款实测上限 4，没超）'
              })(),
            },
            说明: '回收判断是拿章末实词比下一章前三分之一，很粗，会漏也会误报。只用来扫一眼有没有整段忘记收线。',
          },
          null,
          2,
        )
      }

      return JSON.stringify({ 结果: '未知 action: ' + action }, null, 2)
    } catch (e) {
      var msg = e instanceof Error ? e.message : String(e)
      return JSON.stringify({ 错误: msg, 提示: 'novel_pacing 内部错误' }, null, 2)
    }
  },
})
