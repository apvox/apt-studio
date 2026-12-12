/**
 * novel_read_state — 读取当前小说状态（3md + 章节进度 + 伏笔 + 时间线 + 知情状态）
 * 写章/规划前调用，了解世界观/人物/进度。
 * V60 大翻新：smartTruncate 按优先级截断——金手指/核心规则永远完整。
 *
 * 补齐伏笔与时间线：工具描述和 AGENTS.md 都写着「世界观/人物库/章节摘要/
 *   伏笔/时间线一次读齐」，实际返回里根本没有这两项。助手于是按文档以为"已经读过伏笔"，
 *   据此判定"没有超期伏笔"，或者干脆跳过 check 调用——工具说谎比工具缺失更糟。
 *
 * 加「知情状态」——这才是叙事状态机对助手的真正接口。
 *
 *   为什么加在这一层而不是写章工具的 prompt 里：
 *   助手是**接管模式**（自己写正文，通过 text 参数传给 novel_write_chapter 落盘）。
 *   接管模式下不会走 LLM 直写，那段 prompt 压根不会被用到——所以把状态注入写章 prompt
 *   对助手等于零作用。它写章前真正会读的东西，只有这个工具。
 *
 *   给什么：「截至当前章，主要人物已经知道的」+「还没轮到他们知道的」。
 *   后者是防说漏的关键——它直接回答"这个人物此刻能不能说这句话"。
 */
import { tool } from '../plugin'
import fs from 'node:fs'
import path from 'node:path'
import { read3md, listChapters, readRecentChapters, smartTruncate, readForeshadows, checkForeshadows, readTimeline, readBriefSummaries, readRecentSummaries, readStyleMemory, readVoiceProfile, readAuthorIntent, readMaterialLibrary, readRealDetailSamples, assembleCharacters, readOutline, readOutlineForChapter, getChapterPlan, listChapterNumbers, readKnowledgeEvents, pickByEntity, chapterDir, projectDir, styleRulesL0, checkBeats, realPassages, formatPassages, extractConcretes, genreGapHint, volumeOf, readReflowFailures } from './novel-core.js'

/** 按角色分组取最近 N 条（越近越相关；一人几百条不能全给） */

/* ── 上下文总预算 ──
 *
 * 每个字段各管各的上限，加起来没有总闸。实测这个返回 15K 字符左右是正常，
 *   但书一长（时间线、章节列表、伏笔都会长）就会顶到 30K+，把注意力预算吃光——
 *   模型最需要的那几栏（人写示范/规则/锚点/细纲）反而被稀释。
 *
 * 所以给一个总量上限，超了按**这一顺序**先丢：从最不影响「这一章怎么写」的开始。
 *   绝不丢：文风示范、写作规则_L0、锚点、本章细纲、当前章号。
 */
const TOTAL_BUDGET = 16000
const DROP_ORDER = [
  '章节列表',
  '时间线最近15条',
  '章节摘要_旧文件',
  '真人细节样本',
  '素材库',
  '未回收伏笔',
  '长弧到期_只提示不催',
  '全书大纲_当前卷',
  '人物知情状态',
  /* 「前情_远章每章一句」**不在可裁列表里**：它是防越写越离谱的那一栏，
   *   而且很便宜（readBriefSummaries 自带 ≤800 字符 / 最多 12 章的上限）。
   *   实测 150 章的书里它被裁过一次——为了省 800 字，把"前面发生了什么"扔了。 */
]

function trimToBudget(obj: Record<string, unknown>): Record<string, unknown> {
  const size = (v: unknown) => (typeof v === 'string' ? v.length : JSON.stringify(v ?? '').length)
  let total = Object.values(obj).reduce((a, v) => a + size(v), 0)
  if (total <= TOTAL_BUDGET) return obj
  const dropped: string[] = []
  for (const key of DROP_ORDER) {
    if (total <= TOTAL_BUDGET) break
    if (!(key in obj)) continue
    const n = size(obj[key])
    obj[key] = '（超出上下文预算，本次未注入）'
    total -= n - size(obj[key])
    dropped.push(key)
  }
  /* 说实话：预算不是硬上限（必保的那几栏加起来可能就超了）。
   *   把实际读数写进返回，模型和人都能看到"这次上下文里到底装了多少"。 */
  obj['上下文预算'] = `已裁 ${dropped.length} 项，当前约 ${total} 字符（预算 ${TOTAL_BUDGET}${total > TOTAL_BUDGET ? '，超出的都是必保项' : ''}）`
  return obj
}

export default tool({
  description:
    '读取当前小说完整状态（世界观/人物库/摘要/章节进度/细纲/伏笔/时间线/人物知情状态/文风记忆/创作罗盘/素材库）。动笔前了解进度时用。',
  args: {
    // 新增可选：传了「这章要写什么」，人物库会按相关度装配
    //   （本章要用的角色完整给，其他只列名字）——比全文截断更聚焦。
    //   不传就退回全文截断，行为跟以前一样，不破坏任何现有调用。
    focus: tool.schema
      .string()
      .optional()
      .describe('可选：本章要写什么（一句话）。传了会按相关度装配人物库——本章用得到的角色完整给，其他只列名字。'),
  },
  async execute(args: { focus?: string }) {
    const { worldbuilding, characters, summary } = read3md()
    const chapters = listChapters()
    const recent = readRecentChapters(3)
    // 伏笔：全量 + 到期/超期判定（AI 需要的是"哪些该收了"，不是原始行）
    const foreshadows = readForeshadows()
    // 修一个一直存在的 bug：「当前章号」从来是 null
    //
    //   `listChapters()` 返回的是**文件名数组**（`['第1章.md', ...]`），
    //   而这里原来写 `chapters.map((c) => c.number)` ——
    //   字符串的 `.number` 是 undefined，于是 `Math.max(...[undefined,...])` = NaN，
    //   `JSON.stringify(NaN)` 输出 `null`。
    //
    //   后果：助手拿到的「当前章号」永远是 null，它只能靠「已有章节数」去猜；
    //   连带 `checkForeshadows(null)` 算出来的「该收/超期」也全是错的。
    //
    //   晚再改：章号解析已抽到 novel-core 的 listChapterNumbers()，
    //     这里直接调，不再自己写一遍（原来 novel_pacing / novel_poison 也各写了一遍）。
    const chapterNumbers = listChapterNumbers()
    const currentChapter = chapterNumbers.length ? Math.max(...chapterNumbers) : 0
    const { due, overdue, longArcDue } = checkForeshadows(currentChapter)
    const open = foreshadows.filter((f) => !f.done)

    // 「章节摘要」这一栏原来给的是 `章节摘要.md` 的内容。
    //   但实测这本书的摘要是**分段存的**：章节摘要.md 只有第 1-15 章，
    //   其余在 章节摘要_16-30章.md / _31-56章.md / _57-60章.md / _61-90章.md 里。
    //   → 助手写第 151 章时，读到的"章节摘要"是**开局那十五章的**，差 135 章。
    //   而且助手是接管模式（自己写正文、用 text 参数落盘），**不经过写章 prompt**，
    //   所以 prompt 里怎么排都影响不到它 —— 它真正能看到的只有这个工具的返回。
    //   修法：优先给「远章每章一句」（章节摘要_精简.md），拿不到才回退旧摘要。
    const recentChs = recent.map((c) => c.number)
    let briefSummaries = ''
    try {
      briefSummaries = readBriefSummaries(recentChs, 12, 800)
    } catch {
      briefSummaries = ''
    }

    // 三个"死数据源"（原来只被写章 prompt 读，助手走接管模式看不到）
    const readSafe = (fn: () => unknown, max: number): string => {
      try {
        const v = fn()
        const s = typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v)
        if (!s || !s.trim()) return ''
        return smartTruncate(s, max)
      } catch {
        return ''
      }
    }
    /* 1200 → 6000
   *
   * 为什么改：文风记忆是**这本书自己长出来的东西**（L1 硬规则 / L2 手法库 /
   * L3 声音卡 / L4 优质段落）。给 1,200 字符时，L1 一占满，后面三层全被截掉——
   * 等于「文风记忆」实际只剩规则，优质段落和声音卡从来没进过 prompt。
   *
   * 用户观察到「改了文风记忆没效果」，根因就在这：**改的那部分没被注入**。
   *
   * 6000 能容纳：L1 约 1500 + L2 约 1200 + L3 约 1500 + L4 约 1800。
   * 如果还不够，说明记忆本身该分层了（不是继续加数字）。
   */
   /* 文风规则的 L0 核心 —— 这是 补的关键一环。
   *
   * 根因：`novel_write_chapter` 里那段带 `${styleRules()}` 的 prompt（12,385 字符）
   *   **只在直写模式执行**。助手走接管模式（自己写正文、传 text 落盘），
   *   那段 prompt 一行都不读 —— 也就是说 novel-style skill、forbidden.md、
   *   good-examples.md 改了等于没改，助手从来没看见过。
   *
   * 修法：L0 由 read_state 每次返回（助手写章前必然调 read_state，这是唯一能保证送达的路径）。
   *   L0 改读 prompts/l0-core.md 单一真源，长度上限 3600（与 novel-core 的 L0_CAP 一致），
   *   不再把 skill 四节挤出去。详细规则（禁词全表/好例/坏例）走 novel_get_style_rules 按需取。
   *
   * 改上限时两处一起改：这里和 novel-core.js 的 L0_CAP。少改一处就是又一次"改了没效果"。
   */
  const styleRulesBrief = readSafe(() => styleRulesL0(), 3600)
  const styleMemoryBrief = readSafe(() => readStyleMemory(), 6000)
    const authorIntentBrief = readSafe(() => readAuthorIntent(), 800)
    const materialBrief = readSafe(() => readMaterialLibrary(), 800)
    // 真人细节样本：从成品原文摘出的细节句，整句不改。
    //
    // 与素材库分开注入：素材库是本书自己的设定细节，可直接用；
    // 样本是别人怎么写的参照，只学质感，不抄内容。合并后助手会分不清能否搬用。
    //
    // 预算 900 字符：当前 12 条跨 4 本书，约 611 字符；余量 300，小幅增补不会被截。
    const detailSampleBrief = readSafe(() => readRealDetailSamples(), 900)
    // 大纲只给到当前卷。
    //
    // 大纲具体到章，还有伏笔总账；整份交给助手等于让它看到尚未发生的情节。
    // 按章装配：写手看不到全本大纲。
    // readOutlineForChapter() 只给高概念、核心引擎、力量体系与当前卷，
    // 后续卷与伏笔总账不给——写第 10 章时返回中搜不到「卷五」「第30章」。
    const outline = (() => {
      try {
        return readOutlineForChapter(currentChapter)
      } catch {
        return { text: '', volumeTitle: null, truncated: false }
      }
    })()
    const outlineBrief = outline.text ? smartTruncate(outline.text, 1600) : ''

    // 角色语气档案（第五个「数据在、助手拿不到」）
    //
    //   档案由 novel_voice_profile action=apply 落盘到 小说资料/角色语气档案.md。
    //   但它只被 novel_write_chapter 的 prompt 读 —— 助手走接管模式，那段不经过。
    //   read_state 原来没有这一栏，所以**即使落了盘，助手也看不到**。
    //   这里补上。取法跟 write_chapter 共用 readVoiceProfile，限 1200 字；
    //   手写成 `## 角色` + 段落也认，不再只认工具生成的 `- ` / `【` 行。
    const voiceProfileBrief = readVoiceProfile(projectDir(), 1200)
    const timeline = readTimeline().slice(-15)

    // 知情状态：只取 knowledge 类，按"当前章"切成已知/未知两栏
    let known: any[] = []
    let unknown: any[] = []
    let hasKnowledge = false
    try {
      // 去重：改用 novel-core 的 readKnowledgeEvents + pickByEntity
      //   （原来这里有个 groupByEntity 自己实现分组，跟 pickByEntity 功能重叠）
      const kn = readKnowledgeEvents()
      hasKnowledge = kn.length > 0
      // 格式化：Event[] → ["第N章 xxx", ...]
      const fmt = (groups: ReturnType<typeof pickByEntity>) =>
        groups.map((g) => ({ name: g.name, items: g.list.map((e: any) => `第${e.chapter}章 ${e.change}`) }))
      // 已知：当前章之前（strictly less）——本章要写的东西不算"已知"
      known = fmt(pickByEntity(kn.filter((e: any) => Number(e.chapter) < currentChapter)))
      // 未知：当前章之后（strictly greater）——这一栏是防说漏用的
      unknown = fmt(pickByEntity(kn.filter((e: any) => Number(e.chapter) > currentChapter)))
    } catch {
      /* 时间线坏了不影响其他字段 */
    }

    const knowledgeBlock = hasKnowledge
      ? {
          截至章号: currentChapter,
          主要人物已经知道的: Object.fromEntries(known.map((g) => [g.name, g.items])),
          还没轮到他们知道的_别让任何人说漏: Object.fromEntries(unknown.map((g) => [g.name, g.items])),
          说明: '占位只取信息量最大的几个角色，不是本章出场名单。本章视角人物不在这几位的，只取相关的用，其余忽略。',
        }
      : '（时间线里还没有 knowledge 记录——如果是老书，跑一次回灌就有了）'

    return JSON.stringify(
      trimToBudget({
        // 字段按「读取价值」重排（Lost in the Middle, arXiv 2307.03172）
        //
        //   同一段信息放在上下文开头或结尾时表现最好，放中间最差。
        //   原来「当前章号」排在第 11 位（正中间），而它是最该被记住的一个。
        //
        //   新顺序：
        //     开头（最该记住）  当前章号 / 下一章要写 / 本章细纲
        //     中段（背景资料）  世界观 / 人物库 / 文风记忆 / 创作罗盘 / 素材库 / 角色语气档案
        //     结尾（第二重要）  伏笔到期 / 人物知情状态 / 章节进度 / 最近3章
        /* 放在最前面：写章前必须先看到规则，再谈别的。
     *   顺序有讲究 —— lost-in-the-middle 说模型对开头和结尾注意力最强，
     *   这一块是整份 read_state 里最必须被遵守的，所以给它开头位置。 */
    写作规则_L0: styleRulesBrief || '（读不到 L0 真源，检查 ~/.config/wuqiao/prompts/l0-core.md 是否存在；跑 npm run prompts:sync 生成）',

    /* 锚点—— 这一栏是「写起来像不像人」的关键。
     *
     * 原理：模型是条件续写器。不给它人写的文本，它只能从训练分布里挑最可能的写法
     *   → 「平均网文腔」（书名+简介+说明文，或者长句+比喻堆砌）。
     *   给它一段**你自己写的/改过的**原文，它的声音就能接住。
     *
     * 为什么放在这个位置（返回对象第 2 个字段）：lost-in-the-middle 说模型对
     *   开头和结尾注意力最强。锚点必须**紧贴生成点**——它越靠近「要写的地方」，
     *   接住的概率越高。
     *
     * 为什么每章都要重新给：模型写 2,500 字会往平均值漂（实测：写长了就把悬念
     *   解释成一场梦、转去上班、妈妈催相亲）。**每 500 字重锚一次**能把它拽回来。
     *   所以这一栏给的不是"参考"，是"必须接着这里写"。
     *
     * 只给上一章**末尾**，不给整章：
     *   整章会占掉上下文，而且中段内容对"接下来怎么写"没有指导价值。
     *   1500 字足够覆盖语气、句式、正在进行的那场戏。
     */
    /* 文风示范（人写原句）—— 这一栏是"文风不再一个模子"的关键。
     *
     * 以前模型能看到的**文字样本**只有一样东西：它自己上一章、上上章的正文
     *   （锚点 1500 + 最近3章各 1200 ≈ 5,100 字，全是 AI 写的）。
     *   旧版本的内置原句池 passages/ 只在 styleRules() 里被用到，那条路只在**直写模式**执行 →
     *   接管模式下这些样本一个字都到不了模型（passage-log.txt 里那句"注入 3 段"是
     *   组装日志，不是送达日志——组装完就丢了）。该池已因版权原因移出发布版。
     *
     * 结果：条件分布里唯一的"正向示范"是模型自己的旧稿，每章都在收敛到自己的均值。
     *   改禁令只是削表面特征，削不掉语体骨架 —— 所以"怎么改都一个模子"。
     *
     * 现在：每章按章号换一组（seed=章号，避免像以前那样每章抽到同一批），
     *   读的是作者放进本书的「风格样本/」，直接进 read_state 的返回，放在靠前位置
     *   （lost-in-the-middle：头尾注意力最强）。
     */
    文风示范_人写原句: (() => {
      try {
        const picked = realPassages(undefined, 3, currentChapter + 1)
        const body = formatPassages(picked)
        /* 原句池已移出发布版（那是别人的版权正文）：
         *   空池是正常状态，不再是"路径配错了"。引导作者用书目录里的「风格样本/」
         *   —— bookPassages() 那条路优先读它，放几段自己的范例就会盖过一切。 */
        if (!body) return '（这次没有真人原句样本。写的时候按 SKILL.md 的手法条目自己把关；想让它更贴你的语感，把几段你自己满意的原文放进这本书的「风格样本/」目录，下次会优先用它们。）'
        /* 题材对不上就直说：样本池里没有这个题材的书，这几段只能给句子的走法，
         *   给不了这个题材的生活细节和说话腔。不说明的话，作者会以为是自己笔力不行。 */
        const gap = genreGapHint(picked, worldbuilding + '\n' + (getChapterPlan(currentChapter + 1) || ''))
        return [
          '下面是真人网文的原句。★不是让你抄，是让你**照着这个语感写**：句子的呼吸、',
          '断句的位置、说话人的口气、细节落在哪里。写完一段，拿它比一比——',
          '主语是"谁"还是"什么"、有没有拿姿态代替感知、同一个词有没有一句里用两次。',
          '',
          body,
          gap ? '\n' + gap : '',
        ].join('\n')
      } catch (e) {
        return '（读不到真人段落池：' + (e && e.message ? e.message : '未知') + '）'
      }
    })(),
    锚点_上一章结尾原文: (() => {
      try {
        const prev = currentChapter
        if (!prev || prev < 1) {
          /* 第一章没有上一章 —— 这里最容易写成"平均网文腔"。
           *   以前只劝作家"给一段文字当锚"，却没有任何地方去读它（空头承诺）。
           *   现在真读：书目录的 参考文风.md / .wuqiao/style-anchor.md。 */
          const anchor = readStyleAnchor(1200)
          if (anchor) {
            return [
              '（这是第一章，没有上一章原文。下面是作家放在「参考文风.md」里的文字——**把它当锚**：',
              ' 句子的长度、断句的地方、说话的口气，都照着它来。）',
              '',
              anchor,
            ].join('\n')
          }
          return '（还没有上一章——这是第一章。没有锚时容易写成"平均网文腔"。想把语感定下来：在书目录放一个 `参考文风.md`，贴一段你想要的文字（1200 字以内，你自己写的或别人写的都行）；下一章开始它会出现在这一栏。'
        }
        const rec = readRecentChapters(1)
        if (!rec || !rec.length) return '（读不到上一章原文）'
        const c = rec[0]
        /* 只给 400 字（原来 1500）。理由：
         *   ① 这段是**上一章的结尾**，也就是模型自己的输出——给的越多，它模仿自己的权重越大；
         *   ② 下面「最近3章内容」里已经有同一章的章尾 800 字 → 1500 字会造成近 1200 字重复注入；
         *   ③ 400 字足够接住语气和正在进行的那场戏。
         *   真正定义语体的应该是上面那栏人写原句，不是这一栏。 */
        const tail = String(c.content || '').slice(-400)
        return [
          `【第${c.number}章 结尾原文（${tail.length} 字）—— 接着这里往下写，不要重述它】`,
          tail,
          '',
        ].join('\n')
      } catch (e) {
        return '（读不到上一章原文：' + (e && e.message ? e.message : '未知') + '）'
      }
    })(),
    当前章号: currentChapter,
    /* 本卷——AI 不知道"该收了"。
     *
     * 实测：让它"写到最后几章"，它写得和平时一样，来不及收线就草草完结（烂尾）。
     * 原因不是不会写，是**没人告诉它这一卷共几章、现在到哪、下一个爆点在第几章**。
     * 这一栏就是把卷纲里那三件事摊在眼前：卷名与章号区间、本章在卷内的位置、
     * 距下一个节奏点还有几章。
     */
    本卷: (() => {
      try {
        const n = currentChapter + 1
        const v = volumeOf(n)
        if (!v) {
          return '（还没写卷纲 `小说资料/卷纲.md`——长篇没有卷，就没有「该收了」的意识，最后几章会和平时一样。'
            + '让作家补一份：每卷记卷名与章号区间、这一卷的目标、卷内节奏点（第几章小高潮/中高潮/卷末））'
        }
        const pos = n - v.from + 1
        const total = v.to - v.from + 1
        const next = (v.beats || []).find((b) => b.chapter >= n)
        return [
          `【${v.head}】第 ${pos}/${total} 章`,
          next
            ? `下一个节奏点：第 ${next.chapter} 章（${next.kind}）——还有 ${next.chapter - n} 章`
            : '（本卷没有标注节奏点）',
          `本卷还剩 ${Math.max(0, v.to - n)} 章收尾${v.to - n <= 3 ? '——**现在就该开始收线，不要再起新支线**' : ''}`,
          v.body ? '\n本卷目标：' + v.body.replace(/^[#\s]*第[^\n]*\n?/, '').trim().slice(0, 260) : '',
        ].filter(Boolean).join('\n')
      } catch {
        return ''
      }
    })(),
    /* 上一章的体检记录 —— 让「量具」变成反馈回路。
     *
     * 写章时的 lint / 文风体检会把结果写进 `章节内容/.lint-第N章.json` 和
     * `.stylecheck-第N章.json`，但**没有任何代码读回它们**（断链审计查出来的）：
     * 数据落在盘上、模型看不到，下一次写章还是从零开始。
     * 这里把它抄进 read_state，写下一章前就能看到上一章到底踩了哪几条。
     */
    上一章体检: (() => {
      try {
        const n = currentChapter
        if (!n || n < 1) return '（还没有上一章）'
        const dir = chapterDir()
        const out: string[] = []
        try {
          const sc = JSON.parse(fs.readFileSync(path.join(dir, `.stylecheck-第${n}章.json`), 'utf-8'))
          out.push(
            `文风计数：动作密度 ${sc.motionDensity} · 自由间接 ${sc.freeIndirectPct}% · 对话句 ${sc.dialoguePct}%（计数不是判决）`,
          )
          /* 只回放**新格式**记录的判定项。
           *   老记录里的 problems 是当年那套「已作废的阈值 + 作弊词表」判出来的，
           *   抄回来等于把退休的规则重新塞进上下文（实测就会这样）。
           *   .stylecheck 现在带 ver:2，没有这个字段的一律只给计数。 */
          if (sc.ver === 2 && Array.isArray(sc.problems) && sc.problems.length) {
            out.push('判定项：' + sc.problems.join('；'))
          } else if (Array.isArray(sc.problems) && sc.problems.length && sc.ver !== 2) {
            out.push('（这份体检是旧格式，里面的判定项已作废，不回放）')
          }
        } catch { /* 没生成过就不提 */ }
        try {
          const lint = JSON.parse(fs.readFileSync(path.join(dir, `.lint-第${n}章.json`), 'utf-8'))
          const rules: string[] = (lint.warnings || []).map((w: { rule?: string }) => w.rule).filter(Boolean)
          if (rules.length) out.push('lint 命中：' + rules.join('、'))
          const voiceWatch = lint.存在型 && Array.isArray(lint.存在型.watch) ? lint.存在型.watch : []
          if (voiceWatch.length) out.push('存在型观察：' + voiceWatch.map((w: { rule?: string }) => w.rule).filter(Boolean).join('、'))
        } catch { /* 同上 */ }
        return out.length ? out.join('\n') : `（第${n}章没有体检记录）`
      } catch (e) {
        return '（读不到上一章体检：' + (e && (e as Error).message ? (e as Error).message : '未知') + '）'
      }
    })(),
        下一章要写: currentChapter + 1,
        // 第 7 个「数据在、助手拿不到」——本章细纲
        //
        //   审计发现：read_state 的 17 个字段里**没有细纲**。
        //   助手写章前拿不到这一章的施工图，只能自己翻文件（它通常不翻）。
        //   而 getChapterPlan 在 早些时候刚修过（原来只认 `## 第N章`，
        //   68 章里只能读 3 章）——修好了却没有出口，等于白修。
        本章细纲: (() => {
          try {
            const plan = getChapterPlan(currentChapter + 1)
            if (!plan || !plan.trim()) {
              return '（第' + (currentChapter + 1) + '章还没有细纲——先用 novel_plan 生成，或让作家补）'
            }

            /* 具体物清单：这一章里"能对上的东西"有几个。
             *   实测：细纲只写"两人见面吃冰淇淋"→ 600 字要求写出 918/1282 字，模型自己发明填充；
             *   写明"欠十一万/欠条三个月/明天九点竞聘/冰柜今天拉走"→ 637 字，几乎没有一句填充。
             *   所以把清单摊在细纲最前面：有几个、分别是哪几个，写的时候得把它们都落进正文。 */
            const items = extractConcretes(plan)
            const thinNote = items.length >= 3
              ? `【本章具体物 ${items.length} 个】${items.join('、')}——每一个都要在正文里落地，不许只写在细纲里。`
              : `【⚠ 本章具体物只有 ${items.length} 个（要 ≥3）】${items.join('、') || '一个都没有'}——`
                + '这一章会靠"编"来填，编出来的就是读者眼里的废话。先补三个能对上的：欠多少钱 / 欠条放了多久 / 几点要去哪 / 谁的什么东西在谁手上。'

            /* 节拍在场提示—— 放在细纲最前面。
             *
             * 实测：纯独处场景动作密度 0.55 / 对话 0%；加个能说话的人 0.24 / 21%。
             * 另一次：电梯（有沉默乘客）0.06 vs 殡仪馆一个人值夜班 0.47（8 倍）
             *
             * → 写手在「这一拍没人在说话」的时候只能用动作填。
             *   所以先把每拍的在场状态摊在眼前，让它知道哪几拍要写对话。
             */
            let head = ''
            try {
              const bc = checkBeats(plan) as {
                pass?: boolean
                beats?: number
                soloPct?: number
                maxConsecutiveSolo?: number
                problems?: string[]
              }
              if (bc && !bc.pass) {
                head =
                  '⚠️ 【这一章的节拍分布——先看清楚再动笔】\n' +
                  '· ' + (bc.beats || 0) + ' 拍里有 ' + (bc.soloPct || 0) + '% 是「没人说话」的\n' +
                  '· 最长连续 ' + (bc.maxConsecutiveSolo || 0) + ' 拍没人说话\n' +
                  (bc.problems || []).map((p: string) => '· ' + p).join('\n') + '\n\n' +
                  '★ 写的时候注意：\n' +
                  '  一个人闷头做事的段落，动作会自然变多——那不是文笔问题，是这场没人可说话。\n' +
                  '  如果细纲某一拍只有一个人在做事，**用这些替代动作**：\n' +
                  '    · 让他想起某个人说过的话（回忆里的对话）\n' +
                  '    · 让他看手机/照片/物件（物件带信息和判断）\n' +
                  '    · 让他的手艺细节承担信息（不是"他做了什么"，是"他为什么这么做"）\n' +
                  '    · 让他在心里跟某个人说话（不用引号、不用"他想"）\n\n' +
                  '---\n\n'
              }
            } catch { /* 体检失败不影响正常输出 */ }

            /* 推进哪条线每章只准推一条。
             *   细纲没写就明说，别默认它能同时推三条——三线都动一点，读者一条都没记住。 */
            const lineRaw = (plan.match(/推进哪条线[:：]\s*([^\n]+)/) || [])[1] || ''
            /* 括号里是模板残留的提示（如「（主线 / 情感线，只挑一条）」），要去掉；
             *   否则没填的细纲会被当成"写了"，反而误导。 */
            const line = lineRaw
              .replace(/[_＿]+/g, ' ')
              .replace(/（[^）]*）/g, ' ')
              .replace(/\([^)]*\)/g, ' ')
              .trim()
            const lineNote = line
              ? `【本章推这条线】${line}\n\n`
              : '【⚠ 细纲没写「推进哪条线」】这一章很可能三线各动一点、哪条都没动。写之前先定一条：主线 / 情感线 / 势力线。\n\n'

            return head + lineNote + thinNote + '\n\n' + smartTruncate(plan, 1800)
          } catch (e) {
            return '（读细纲失败：' + String(e) + '）'
          }
        })(),

        世界观: smartTruncate(worldbuilding, 2500),
        // 修「同类型」bug（跟 write_chapter 那个人物注入是同一个毛病）
        //
        //   原来：只有传了 focus 参数才调 assembleCharacters(focus)，
        //        否则回退 smartTruncate(人物库全文, 2500)。
        //   实测问题：smartTruncate 把 10 个角色卡等比例压缩 ——
        //        原文 2447 汉字 → 压缩后 1150 汉字，**保留 47%**，
        //        每个角色卡只剩 42-66%，设定丢了一半。
        //
        //   而写某一章其实只需要 2-4 个角色。按细纲只给相关的，
        //   每个都能给全（1200 字符上限够 2-4 张完整卡）。
        //
        //   修法：没传 focus 时，用**下一章细纲**当 focus。
        //        细纲里一定写了出场人物（第96章：「收口台词（丙十七或宋昭）」）。
        //        细纲也没有才回退全量压缩。
        人物库: (() => {
          let edges = ''   // 声明必须在 try 外面——下面 catch 之后还要用它
          try {
            const explicitFocus = String(args?.focus || '').trim()
            let focus = explicitFocus
            if (!focus) {
              // 用下一章细纲当 focus（写下一章时要谁出场）
              try {
                const nextPlan = getChapterPlan(currentChapter + 1)
                if (nextPlan && nextPlan.trim()) focus = nextPlan
              } catch { /* 细纲读不到就继续走回退 */ }
            }
            /* 人物关系边人物库是一人一张卡，卡与卡之间没有边。
             *   写多线时「这两人现在什么关系」只能靠前情摘要猜。
             *   格式：人物库里一行一条，`【关系】A —(什么关系)→ B｜第N章起`。
             *   只注入本章细纲里出现过名字的边——全量注入等于把整张关系表塞进来，反而稀释。 */
            edges = (() => {
              const all = String(characters || '').split(/\r?\n/)
                .filter((l) => /^\s*[-*]?\s*【关系】/.test(l))
              if (!all.length) return ''
              const scope = String(focus || '')
              const picked = (scope.trim()
                ? all.filter((l) => l.replace(/^\s*[-*]?\s*【关系】/, '')
                    .split(/[—\-→|｜()（）：:、，,]+/)
                    .some((n) => n.trim().length >= 2 && scope.includes(n.trim())))
                : all).slice(0, 8)
              return picked.length
                ? '\n\n【本章相关关系】（人物库里的关系边，只列本章会碰到的）\n' + picked.map((l) => l.trim()).join('\n')
                : ''
            })()
            if (focus) {
              const a = assembleCharacters(focus, 2000)
              if (a && a.trim()) return a + edges
            }
          } catch { /* 任何异常都走回退 */ }
          return smartTruncate(characters, 2500) + edges
        })(),
        // 补齐三个「只被写章 prompt 读、助手看不到」的数据源
        //
        //   审计发现：文风记忆 / 创作罗盘 / 素材库 三个文件，全仓库只有
        //   novel_write_chapter.ts 的 prompt 读过。而助手是接管模式，
        //   那条 prompt 它根本不进 —— 于是这三样对它等于不存在。
        //   可这三样恰恰是"比规则更重要"的东西：
        //     · 文风记忆 = 作家亲口确认过的写作偏好、改稿学习、优质段落
        //     · 创作罗盘 = 全书承诺 / 核心卖点 / 必须保留的设定
        //     · 素材库   = 「这本书只有你会这样写」的专属细节
        //   三样合计约 2000 字符，而这个返回本来就有 ~10000 字符，加得起。
        文风记忆: styleMemoryBrief || '（还没有文风记忆——作家跟你聊过写作偏好后让它落盘就有了）',
        创作罗盘: authorIntentBrief
          || '（创作罗盘是空的：用 novel_update_state file=author_intent 写入全书一句话承诺 / 核心卖点 / 必须保留的设定 / 必须避免的坑——写章时只注入前 1200 字）',
        素材库: materialBrief
          || '（素材库是空的：用 novel_update_state file=material 写入这本书专属的细节（谁的习惯、哪条街的什么味道）——写章时只注入前 800 字）',
        // 新增：爆款原文细节样本
        //   注意区分：素材库是"我们的细节，可以直接用"；
        //     这一栏是"别人怎么写的，只学质感、不抄内容"。
        真人细节样本: detailSampleBrief || '（暂无——小说资料/真人细节样本.md 里没有可注入的条目）',
        // 未来要求：这本书接下来要往哪走（五卷骨架/每卷要发生什么）
        // 只给到当前卷为止，不给后面几卷（写手不许看见未来）
        全书大纲_当前卷: outlineBrief || '（还没有大纲.md——长篇建议先有骨架，否则写着写着会迷）',
        // 角色语气档案：每个人说话该什么习惯（句长/问句率/口头禅）
        角色语气档案: voiceProfileBrief || '（还没有落盘——让作家跑 novel_voice_profile action=build 看过，再 action=apply）',
        // 优先给远章一句话版（真正能衔接上）；没有才回退旧的详细摘要
        //   回退走 readRecentSummaries（会合并 章节摘要_*.md 分段文件）——
        //   原来直接 smartTruncate(summary, 1800)，只读单文件，分段摘要书会退回到开局那几章。
        前情_远章每章一句: briefSummaries || '（还没有精简版摘要——写章时的摘要层现在只追加到 章节摘要.md；需要远章一句话版时让作家跑一次压摘要）',
        章节摘要_旧文件: briefSummaries ? '（已改用上面的「前情_远章每章一句」，这里不再注入）' : readRecentSummaries(6),
        已有章节数: chapters.length,
        章节列表: chapters,
        // 取章尾不取章头：下一章要接的是结尾，不是开头。每章 800 字（原 1200）
        //   与上面「锚点」不再重复 1200 字，省下的预算给了「文风示范」。
        最近3章内容: recent.map((c) => `【第${c.number}章】\n${c.content.slice(-800)}`).join('\n\n'),
        伏笔总数: foreshadows.length,
        未回收伏笔: open.map(
          (f) => `- ${f.name}（埋设第${f.plantedAt ?? '?'}章→计划回收第${f.recycleAt ?? '?'}章）`,
        ),
        该回收的伏笔: due.map((f) => `- ${f.name}（计划第${f.recycleAt}章回收，当前第${currentChapter}章）`),
        已超期未回收: overdue.map(
          (f) => `- ${f.name}（计划第${f.recycleAt}章回收，当前第${currentChapter}章——已超期）`,
        ),
        // 长弧伏笔到期：只提示，不催
        //   回收逾期更适合当成章节级提醒或质量债，不足以单独证明全书计划失配；
        //   这些伏笔的回收章写着「卷五全收」之类，现在还没到收的时候。
        长弧到期_只提示不催: longArcDue.map(
          (f) => `- ${f.name}（原文标注「${f.recycleText || ''}」，跨卷回收，别急着现在收）`,
        ),
        时间线最近15条: timeline,
        人物知情状态: knowledgeBlock,
        回灌未完成: (() => {
          const fails = readReflowFailures()
          const keys = Object.keys(fails).filter((k) => Number(k) <= currentChapter)
          if (!keys.length) return ''
          return keys
            .sort((a, b) => Number(a) - Number(b))
            .map((k) => `第${k}章：回灌中途失败（${fails[k].reason}）。该章的人物状态/伏笔/时间线仍是重写前的旧值——`
              + `要么重写该章，要么用 novel_update_state 手工补记。`)
            .join('；')
        })(),
        // 技能路由的"最后一公里"：
        //   路由表写进了 AGENTS.md，但第 4 章实测模型一次都没 read skills/——
        //   它拿到 read_state 就直接开写。这里在返回里放一句明确的下一步，
        //   让它知道"写正文前该开哪一篇"。不是命令，是提示；不读也能写，
        //   但读了才知道硬规则（禁环境开场/禁点题说教/禁降智）在哪。
        下一步: '写正文前先看系统提示的「可用技能」清单，有对口的就 skill_read 读全文再照做；清单里没有的名字不要调，会读不到。文风的长材料（禁词全表/好例坏例）用 novel_get_style_rules 现取，不必整份搬进上下文。',
      }),
      null,
      2,
    )
  },
})
