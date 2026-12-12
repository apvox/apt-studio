/**
 * novel_write_chapter — 写新章节（直写模式，V60 大翻新）
 *
 * 流程：读 3md + 最近章节 → DeepSeek 直写整章00字）→
 *       保存到 章节内容/第X章.md → 追加章节摘要 → 提取人物库更新建议（不自动写入——由作家决定）。
 * 生成后零改写（原文即最终稿——用户实测结论：一切后处理都会破坏原文）。
 * V60 大翻新：smartTruncate 保证金手指/核心规则完整传入写章 prompt。
 */
import { tool } from '../plugin'
import {
  deepseek, read3md, readRecentChapters, nextChapterNumber, saveChapter,
  smartTruncate, styleRules, searchKnowledge, KB_AUTO_INJECT, readStyleMemory, readStyleRules,
  readVoiceProfile,
  applyRevisedTask,
  reviseChapterTask,
  retractChapterState,
  chapterDelta,
  getChapterPlan, isPlanDone, markPlanDone, readRecentSummaries, readBriefSummaries, readPlan, assembleCharacters,
  addForeshadow, recycleForeshadow, checkForeshadows, autoRecycleDue, appendTimeline,
  hasChapterReflow, markChapterReflow, clearChapterReflow, clearChapterEntries, readTimeline,
  snapshotStateFiles, restoreStateFiles, markReflowFailed, clearReflowFailed,
  writebackCharacters, writebackWorld, upsertSummary,
  readAuthorIntent, ensureAuthorIntent,
  readMaterialLibrary,
  lintChapterText,
  redlineCheck,
  quickConsistency,
  lintHumanVoice,
  checkStyle,
  chapterDir,
  readKnowledgeEvents,
  pickByEntity,
  projectDir,
  checkPlanThickness,
  extractConcretes,
  chapterWriteFile,
  recordChapterTitle,
  chapterNumberFromName,
  boardBlock,
} from './novel-core.js'
import fs from 'node:fs'
import path from 'node:path'

/**
 * 错误文案归一化：去掉本机绝对路径。
 *
 * 回执是模型/作者都会读的文本。fs 报错常带 `<用户目录>\Documents\…\第3章.md`——
 * 既泄露用户名，又让回执在不同机器上没法复读。路径换成 `<本机路径>` 即可，
 * 文件名本身（正文/摘要）已经写在句子里了。
 */
function safeErrorText(e: unknown, limit = 300): string {
  const raw = e instanceof Error ? e.message : String(e)
  return raw
    .replace(/[A-Za-z]:\\[^\s，。；：、)'"<>]+/g, '<本机路径>')
    .replace(/\/(?:Users|home|root|mnt|private|var\/folders)\/[^\s，。；：、)'"<>]+/g, '<本机路径>')
    .slice(0, limit)
}

/**
 * 待确认变更落盘：`.wuqiao/chapter-<N>.json`
 *
 * 为什么：低置信（0.5–0.8）的变更只活在**这一次**工具返回值里。会话断了、上下文被压缩，
 * 或者本章被重写，这批条目就没了——作家再也没机会点头；而重写会把模型提取结果再算一遍，
 * 同一批条目重新弹一次，越写噪音越多。
 * 现在按章记账：同一段文字只留一条（firstSeen 记首次出现时间），
 * 重跑只把**没有报过**的条目交出去，并告诉调用方"另有几条上次已上报"。
 *
 * 不读回"已确认"集合：确认动作发生在会话里（作家点头→novel_update_state 写回），
 * 这边没有可信的确认信号，假装有会反而把真实待确认项吞掉。
 */
function persistPendingConfirm(chapter: number, items: string[]): { fresh: string[]; repeat: number; file: string } {
  const dir = path.join(projectDir(), '.wuqiao')
  const file = path.join(dir, `chapter-${chapter}.json`)
  let prevItems: Array<{ text: string; firstSeen: string }> = []
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
    if (Array.isArray(raw?.items)) {
      prevItems = raw.items.filter((x: any) => x && typeof x.text === 'string')
    }
  } catch { /* 首次写 / 旧文件坏了：都当没有 */ }
  const seen = new Map<string, string>(prevItems.map((x) => [x.text, x.firstSeen]))
  const now = new Date().toISOString()
  const fresh: string[] = []
  for (const item of items) {
    const text = String(item || '').trim()
    if (!text || seen.has(text)) continue
    seen.set(text, now)
    fresh.push(text)
  }
  if (seen.size > 0) {
    try {
      fs.mkdirSync(dir, { recursive: true })
      const body = { chapter, updatedAt: now, items: [...seen].map(([text, firstSeen]) => ({ text, firstSeen })) }
      fs.writeFileSync(file, JSON.stringify(body, null, 2), 'utf-8')
    } catch { /* 写不进只影响"下次不重复上报"，不阻塞写章 */ }
  }
  /* 回执里只给相对书目录的位置：绝对路径会把用户名/盘符带进模型上下文与聊天记录 */
  const rel = path.relative(projectDir(), file).split(path.sep).join('/')
  return { fresh, repeat: Math.max(0, items.length - fresh.length), file: rel }
}

/**
 * `readKnowledgeEvents` / `pickByEntity` 是补进来的 import。
 *
 * 症状：`buildKnowledgeNote()` 里调了这两个函数，但它们**不在 import 列表里**。
 *   而整个函数包在 try/catch 里：
 *     try { const kn = readKnowledgeEvents() ... } catch { return '' }
 *   → `ReferenceError: readKnowledgeEvents is not defined` 被 catch 吞掉
 *   → 该函数**永远返回空串** → 写章 prompt 里「人物知情状态」那一段**一直是空的**。
 *
 * 影响面：防穿帮这条核心机制从来没生效过。字段定义、注释、设计说明全写着"有"，
 *   但实际注入的内容是零。这是「结构在、内容是空的」那一类——
 *   数一数字段个数、看一眼代码里有没有这个函数名，都发现不了。
 *
 * 发现渠道：助手体检时开的静态审查 subagent，它的 prompt 里列了这个疑点
 *   （原话：「novel_write_chapter.ts 里用了未导入的 readKnowledgeEvents/pickByEntity，请确认」）。
 *   我拿导入完整性审计复核，确认属实。
 *
 * 这也说明：`node --check` 和 `tsc --noEmit` **都发现不了这类 bug**——
 *   语法合法、类型靠 catch 兜底。必须靠「静态比对 import vs 使用」或「真跑一次看内容」。
 */

/** 该章正文文件是否已存在（判"新写"还是"重写"的唯一依据——不看参数从哪来） */
function fileExistsForChapter(n: number): boolean {
  try {
    const dir = chapterDir()
    /* 判据用 novel-core 的 chapterNumberFromName（认中文数字章号与各种变体）。
       原来这里是本地正则 `^(?:新书)?第${n}章.*\.md$`：`第十二章.md` 这种旧书
       判成"不存在" → 走新写分支 → 同一章被当成新章再写一份、摘要再追加一块。 */
    return fs.readdirSync(dir).some((f) => f.endsWith('.md') && chapterNumberFromName(f) === n)
  } catch { return false }
}


// ══════════════════════════════════════════════════════════════════════════
// 写盘前内容检查
// ══════════════════════════════════════════════════════════════════════════
//
// 目的只有一个：拦住"明显不是正文"的东西被当成正文写进去。
// **不判断写得好不好**——那是另一回事，工具不该管。
//
// 分级原则（误报会腐蚀信任，参见文件内检查处的长注释）：
//   level 0  正常
//   level 1  可疑 → **照写**，只加警告
//   level 2  极度可疑 → 拒写
//
// 2 级的条件设得极严，正常小说几乎不可能同时满足：
//   要么汉字 < 150（一章都写不到 150 字），
//   要么重复率 > 45%（同一句话反复贴）
function checkSuspiciousContent(text: string, minHan = 100): {
  level: 0 | 1 | 2
  reasons: string[]
  stats: { han: number; repeatRatio: number; topRepeat: string }
} {
  const reasons: string[] = []

  // ── 统计 ────────────────────────────────────────────────────────────
  const han = (text.match(/[\u4e00-\u9fa5]/g) || []).length

  // 重复率：按标点/换行切块，看重复块占了多少
  const chunks = text
    .split(/[。！？…\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6)
  const seen = new Map<string, number>()
  for (const c of chunks) seen.set(c, (seen.get(c) || 0) + 1)
  let topRepeat = ''
  let topCount = 0
  for (const [c, n] of seen) {
    if (n > topCount) { topCount = n; topRepeat = c }
  }
  const repeatRatio = chunks.length ? (topCount * topRepeat.length) / Math.max(1, text.length) : 0

  // ── 1 级：关键词（高精度——正常小说正文不会出现这些）─────────────
  //   故意写窄：只认"明确在说测试"的话，不认泛泛的"试试"。
  const KEYWORDS = [
    /测试文本/,
    /仅用于检查/,
    /仅用于测试/,
    /工具是否已重新加载/,
    /工具重载/,
    /工具加载/,
    /lorem ipsum/i,
    /^\s*test\s+test\s+test/i,
  ]
  for (const k of KEYWORDS) {
    if (k.test(text)) {
      reasons.push('含测试类字样：' + String(k).slice(1, -1))
      break
    }
  }

  // ── 1 级：偏短 ────────────────────────────────────────────────────────
  //   正常一章 2000+ 汉字；写到 600 以下通常是"被截断"或"不是正文"。
  //   这里只警告不拦——短章（过场/插曲）是合法的。
  if (han > 0 && han < 600) {
    reasons.push('只有 ' + han + ' 汉字（正常一章 2000+）')
  }

  // ── 1 级：高重复 ──────────────────────────────────────────────────────
  if (repeatRatio > 0.25) {
    reasons.push('重复块占比 ' + Math.round(repeatRatio * 100) + '%：' + topRepeat.slice(0, 30) + '…')
  }

  // ── 定级 ──────────────────────────────────────────────────────────────
  let level: 0 | 1 | 2 = 0
  if (reasons.length) level = 1

  // 2 级：只有这两种极端情况才拒写
  //   阈值 100 是权衡过的：正常小说几乎不写 100 汉字以下的"章"，
  //     但实验性过场（一段话一章）可能有——那也到 100 以上了。
  //     原来设 150 太紧，测试时把 17 字的极端过场也拦了（该拦），
  //     但 120 字左右的合法短章会被误拦，所以放宽到 100。
  const ultraShort = han > 0 && han < minHan
  const ultraRepeat = repeatRatio > 0.45
  if (ultraShort || ultraRepeat) {
    level = 2
    if (ultraShort && !reasons.some((r) => r.includes('汉字'))) reasons.push('只有 ' + han + ' 汉字')
    if (ultraRepeat && !reasons.some((r) => r.includes('重复'))) {
      reasons.push('重复块占比 ' + Math.round(repeatRatio * 100) + '%')
    }
  }

  return { level, reasons, stats: { han, repeatRatio, topRepeat: topRepeat.slice(0, 60) } }
}

export default tool({
  description: '写一章正文（默认自动编号；指定章号=重写该章）。写正文核心工具，内部含细纲/回灌/摘要全链。',
  args: {
    requirement: tool.schema.string().describe('本章要求（情节方向/必须发生的事件/用户指令）'),
    wordTarget: tool.schema.number().optional().describe('目标字数（可选；不传就按本章事件写完即止，不凑字数）'),
    chapterNumber: tool.schema.number().optional().describe('指定章节号（重写该章——覆盖旧稿；不传则自动下一章）'),
    allowJump: tool.schema.boolean().optional().describe(
      '默认 false：章号比「下一章」大出一截时拒绝（防止把 3 写成 30 这类笔误落成跳号章）。'
      + '确实要先写后面的章节时才传 true。'
    ),
    text: tool.schema.string().optional().describe('作家确认后的新版本正文（重写确认落盘）：传了则跳过 LLM 正文生成，直接用该文本落盘+摘要+回灌；不传则走 LLM 生成'),
    append: tool.schema.boolean().optional().describe(
      '分段写：true 时把 text **追加**到本章末尾（不覆盖已有内容）。一章建议分 3-4 次，每次 600-800 字——'
      + '一次生成 2500 字会往训练分布的平均写法塌回去。追加完最后一段时传 finalize:true 收尾（摘要+回灌只跑一次）。',
    ),
    finalize: tool.schema.boolean().optional().describe('配合 append：false=这段还没写完，不做摘要/回灌；true 或不传=本章结束，走完整收尾'),
    summary: tool.schema.string().optional().describe('接管模式：已写好的章节摘要（≥20字）——与 text 配套传入，跳过 LLM 摘要'),
    settlementJson: tool.schema.string().optional().describe(
      '接管模式：本章状态变更结算表 JSON——与 text 配套传入，跳过 LLM 回灌提取。'
      + '七个键（没变化给空数组）：'
      + '{"characters":[{"name":"角色","change":"旧→新","confidence":0.9}],'
      + '"newCharacters":[{"name":"","info":"30字内定位","confidence":0.9}],'
      + '"world":[{"type":"new_location|faction|rule|info","content":"20字内","confidence":0.9}],'
      + '"foreshadows":[{"name":"","content":"","recycleChapter":0,"confidence":0.9}],'
      + '"recycledForeshadows":[{"name":"本章点破/回收的伏笔名"}],'
      + '★recycledForeshadows 不是可选项：前面给了「本章该回收」清单，正文里真回收了哪条，就把清单里那条的名字**原样抄进来**（连"没编号的"这种前缀一起抄），不要缩写、不要另起名字；一条都没回收才给空数组。',
      + '"knowledge":[{"name":"角色","knows":"他这一章新知道了什么","confidence":0.9}],'
      + '"timeline":[{"event":"关键事件，20字内"}]}。'
      + '★knowledge 最重要：记「谁在这一章知道了本来不知道的事」，写后面章节时判断"这个人此刻能不能说这句话"全靠它。只记本章新获得的。',
    ),
  },
  async execute(args: { requirement: string; wordTarget?: number; chapterNumber?: number; text?: string; summary?: string; settlementJson?: string; append?: boolean; finalize?: boolean }) {
    /* 意图与原稿基线。
     * 接管模式（作者自带稿）不套统一篇幅——原稿就是基线。
     * 三种意图从 requirement 里认：润色（默认）/ 扩写 / 精简；认不出按润色。
     * 目标跟着原稿走：扩写 1.5 倍，其余按原稿；显式 wordTarget 永远优先。 */
    const rawRequirement = String(args.requirement || '')
    const intent: 'polish' | 'expand' | 'condense' =
      /精简|压缩|删减|砍短|缩短|收紧/.test(rawRequirement) ? 'condense'
        : /扩写|加长|扩充|展开|补写|写长/.test(rawRequirement) ? 'expand'
          : 'polish'
    /* 原稿基线按**汉字**数算，和下面实际字数同一把尺子；
     * 纯外文稿（没有汉字）才退回字符长度，免得目标恒为 0。 */
    const takeoverSource = typeof args.text === 'string'
      ? ((args.text.match(/[\u4e00-\u9fa5]/g) || []).length || args.text.trim().length)
      : 0
    const target = args.wordTarget
      || (takeoverSource > 0 ? Math.round(takeoverSource * (intent === 'expand' ? 1.5 : 1)) : 0)
    /* 接管模式短路：带了 text 就只做「落盘 + 摘要 + 回灌」。
     *   以前这里无条件把读 3md、读最近 3 章、读远章摘要、检索知识库（一次 12s 超时 HTTP）、
     *   装配人物卡、拼出 33-36K 字符的 prompt 全跑一遍，然后整段丢掉——一次白跑不换任何东西。
     *   作者自己在下面 :362 那段注释里已经写明「这段 prompt 助手看不到」。 */
    const isTakeover = typeof args.text === 'string' && args.text.trim().length > 0
    const { worldbuilding, characters } = isTakeover
      ? { worldbuilding: '', characters: '' }
      : read3md()
    const recent = isTakeover ? [] : readRecentChapters(3)
    // 章号指定：不传=自动下一章；传 N=重写第 N 章（覆盖旧稿）
    //  （修复：反复生成第一章会变成第二章的问题——助手现在可以明确指定重写哪章）
    // 重写场景自动识别加固：requirement 明确"重写/修改/覆盖 第N章"但没传 chapterNumber 时
    //   工具侧自动解析（AGENTS.md 纪律存在但助手偶发不遵守——防"重写第一章写成第二章"叠章）
    let chapterNumber = args.chapterNumber
    if (chapterNumber == null) {
      // 重写场景自动识别加固：requirement 明确"重写/修改/覆盖 第N章"但没传 chapterNumber 时
      //   工具侧自动解析（AGENTS.md 纪律存在但助手偶发不遵守——防"重写第一章写成第二章"叠章）
      // 收紧为"整句都以重写为目标"才认。
      //   若只要 requirement 里 20 字以内同时出现「第N章」和重写词就当成重写目标，
      //   于是「第 12 章提到的那把刀本章要重写一次」会把第 12 章直接覆盖掉，
      //   绕过 AGENTS.md 的「重写先给用户过目」纪律。
      //   现在只有当重写词直接修饰这一章（"重写第12章"/"第12章重写"这种紧邻结构）才认，
      //   并且即使认出来，也只是把它标成 isRewrite 走备份+摘要 upsert。
      // 覆盖策略：覆盖前自动备份到 章节内容/.backup/，然后直接写，不询问、不展示。
      //   注释与行为必须一致：后来的人照注释读代码，会以为还有一段逻辑要维护。
      const cnMap: Record<string, number> = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 }
      const cnToNum = (s: string): number => {
        if (s === '十') return 10
        if (s.length === 1) return cnMap[s] ?? NaN
        if (s.startsWith('十')) return 10 + (cnMap[s[1]] ?? 0)
        if (s.endsWith('十')) return (cnMap[s[0]] ?? 0) * 10
        return (cnMap[s[0]] ?? 0) * 10 + (cnMap[s[2]] ?? 0)
      }
      const RW = '(?:重写|修改|覆盖|重新写|改写|重做|替换|从写)'
      const CH = '第\\s*(\\d+|[一二三四五六七八九十]+)\\s*章'
      // 紧邻式：重写词与「第N章」之间不允许出现实词（只允许空白/标点/连接词）
      const TIGHT = new RegExp(`(?:${CH}\\s*(?:这一?章)?[，,、：:]?\\s*(?:整章)?\\s*${RW}|${RW}(?:整章|这一?章)?\\s*${CH})`)
      const rm = args.requirement.match(TIGHT)
      if (rm) {
        const raw = rm[1] || rm[2]
        if (raw != null) {
          const n = /^\d+$/.test(raw) ? parseInt(raw) : cnToNum(raw)
          if (!isNaN(n) && n > 0) {
            chapterNumber = n
            console.warn(`[novel-core] 从 requirement 识别为重写第 ${n} 章：${args.requirement.slice(0, 60)}`)
          }
        }
      }
    }
    /* 修实测 bug：append 分段写时，第 2 段没传 chapterNumber 会掉进
       nextChapterNumber() —— 第 1 段刚把第 2 章写出来，"最后一章+1" 就成了 3，
       于是第 2 段直接撞上「第3章没有细纲」硬报错（死线回廊实测，助手自己纠正了一次）。
       用 `<书>/.wuqiao/current-writing.json` 记住"我正在写第几章"：
       每段 append 结束（未 finalize）时写，finalize 时删。
       （不能复用 .appending-第N章：那个标记只在"已有旧文本"时写，
         而第 1 段 append 新章时 prevText 是空的，恰好不会写。） */
    if (chapterNumber == null && args.append === true) {
      try {
        const p = path.join(projectDir(), '.wuqiao', 'current-writing.json')
        if (fs.existsSync(p)) {
          const j = JSON.parse(fs.readFileSync(p, 'utf-8'))
          if (Number.isFinite(j?.chapter) && j.chapter > 0) chapterNumber = j.chapter
        }
      } catch { /* 读不到就按下一章走 */ }
    }
    if (chapterNumber == null) chapterNumber = nextChapterNumber()

    /* 章号必须是正整数：0 / 负数 / 非数字落下去会生成「第0章.md」这种文件，
       之后 listChapters 认不出、nextChapterNumber 也回不到正轨。 */
    if (!Number.isInteger(chapterNumber) || chapterNumber <= 0) {
      return JSON.stringify({
        错误: `chapterNumber 必须是正整数（收到 ${JSON.stringify(args.chapterNumber)}）`,
        提示: '不指定章号会自动取下一章；要重写旧章请传已有的章号。',
      }, null, 2)
    }

    /* 跳号守卫：有细纲不代表章号是对的。把「第 3 章」误写成 30 时，旧实现会
       安静地落一个「第30章.md」，后面所有「下一章」都跟着错位。默认拒绝，
       确实要先写后面章节时传 allowJump:true。重写已存在的章不受影响。 */
    if (!args.allowJump && chapterNumber > nextChapterNumber() && !fs.existsSync(chapterWriteFile(chapterNumber).file)) {
      const next = nextChapterNumber()
      return JSON.stringify({
        错误: `第 ${chapterNumber} 章是跳号：本书当前写到第 ${next - 1} 章，下一章应是第 ${next} 章。`,
        提示: '若只是章号写错，改成正确章号重试；确实要先写后面的章节，请传 allowJump:true。',
      }, null, 2)
    }

    /* 断点续跑：这一章已经落下几段？
     *   分段写挂掉（网络、超时、额度）之后，下一趟如果不知道"前面已经有东西"，
     *   模型就会从开头重写一遍——用户看到的是整章重来、token 白花。
     *   这里把已写进度写成一句硬提示塞进 prompt，让它只写下一段。 */
    let resumeHint = ''
    try {
      const rp = path.join(projectDir(), '.wuqiao', 'current-writing.json')
      if (args.append === true && fs.existsSync(rp)) {
        const rj = JSON.parse(fs.readFileSync(rp, 'utf-8'))
        if (rj && rj.chapter === chapterNumber && Number(rj.segments) > 0) {
          resumeHint = `【接着写·别重写】第${chapterNumber}章已经落了 ${rj.segments} 段、约 ${rj.chars} 字`
            + `（在 章节内容/第${chapterNumber}章.md 里）。这一趟只写**下一段 600–800 字**，`
            + '从上一段结尾往下接；不要重发开头，不要复述已经写过的场面。'
        }
      }
    } catch { /* 没有进度就按新段走 */ }

    const recentText = recent.length > 0
      ? recent.map(c => `【第${c.number}章】\n${c.content.slice(-1500)}`).join('\n\n')
      : '（这是第一章）'

    // 摘要层重做（goal-23f32705）
    //
    //   旧：readRecentSummaries(5) = 最近 5 章「详细摘要」，实测 7205 字，
    //       占 prompt 大段 43%；而其中最后 3 章的内容下面又以**逐字正文**注入一次
    //       （recentText）——同一批内容进两次。
    //
    //   文献依据：
    //   · Lost in the Middle（Liu et al. 2023，被引 7208）：上下文中间最容易被忽略，
    //     缓解办法是「关键内容放两头、避免 middle-stuffing」。
    //   · Inkfluence AI 公开的写小说实现：故事圣经 + **最近三章逐字** + 运行记录，
    //     没有「最近N章详细摘要」这一层。
    //
    //   新：摘要层只负责**补逐字正文够不到的远章**，每章一句（≤80 字），
    //       排除最近 3 章（那些有正文），总长 ≤800 字。
    //       实测：从 7205 字 → 489 字，覆盖 12 章而不是重复 5 章。
    const recentChapterNums = recent.map((c) => c.number)
    const briefSummaries = isTakeover ? '' : readBriefSummaries(recentChapterNums, 12, 800)
    // 兼容：精简版文件还没生成时，回退到旧的详细摘要（但只取 3 章，别再一次塞 7000 字）
    const fallbackSummaries = (isTakeover || briefSummaries) ? '' : readRecentSummaries(3)

    // 知识库自动注入（默认开启：NOVEL_KB_AUTO=off 才关）
    // 注意力稀释护栏：只注入高质量相关内容 ≤800 字；失败/无结果不注入
    let kbContext = ''
    if (!isTakeover && KB_AUTO_INJECT) {
      kbContext = await searchKnowledge(args.requirement, 3)
    }

    // 素材库注入（内容层——作家亲手填的专属细节；活人感：AI 细节=语料平均值，
    //   作家喂的细节=这本书独有的。未填写/空模板 → 空串不注入，零成本）
    const materialContext = isTakeover ? '' : readMaterialLibrary()

    // 角色语气档案注入（AI 味的头号来源是「所有人说话一个样」）。
    //   档案由 novel_voice_profile action=apply 从已写章节统计落盘；没建档就空串不注入。
    //   限长 800 字（和知识库同款护栏——注意力稀释）。
    const voiceProfileText = isTakeover ? '' : readVoiceProfile(projectDir(), 800)

    // 细纲注入（Phase A 有细纲则严格执行；无则提示助手先规划
    const chapterPlan = getChapterPlan(chapterNumber)
    // P0.1 细纲硬约束有细纲体系（细纲.md 非空）但该章无细纲 → 硬报错
    //   （ainovel-cli 确定性思想：流程硬约束，不给模型自由发挥空间）
    if (!chapterPlan && readPlan().trim()) {
      throw new Error(`第${chapterNumber}章没有细纲（小说资料/细纲.md）——必须先调用 novel_plan chapter ${chapterNumber} 生成细纲再写章。写章必须按细纲推进，不得脱离细纲自由发挥。`)
    }
    const planNote = chapterPlan
      ? `【本章细纲（写章必须严格执行）】\n${chapterPlan}\n
★ 细纲里「【人物此刻】」那一栏是本章视角渗透的唯一依据——整章要贴着他的判断走，写出"他会注意到哪一点"，不是"这个东西什么样"。
★ 细纲里「开头」和「结尾」两栏，是排期定的，不许改成别的写法（全书 150 章都写"人被吵醒/门被推开"，就是句式指纹；每章都留钩子，钩子就失效了）。
`
      : ''

    /* 修：`dir` 在这个作用域里从来没声明过。
     *   下面 boardBlock / chapterDelta / reviseChapterTask 都在用它 ——
     *   也就是说「写章」这条路上每次都会 ReferenceError（只是接管模式下先返回了，没走到这）。
     *   之所以一直没被发现：这几行是分几次加进来的，加的时候都没跑过一次真实写章。 */
    const dir = chapterDir()
    const system = '你是资深中文网文作者，笔力老练，节奏明快。只输出小说正文，不要标题，不要任何说明。'
    const styleMemory = isTakeover ? '' : readStyleMemory()
  // 拆书产出的写作约束（.wuqiao/style-rules.md）：短、只讲怎么落笔。两种模式都注入——
  // 它是这本书的写法，不是\"直写模式才用的偏好\"。
  const styleRulesBook = readStyleRules()
/* 团队结论：拆书/评审/大纲各领域留下的结论，按 key 取最新一条。
   有才注入——没有就不占字。 */
const boardText = boardBlock(dir, { chapter: chapterNumber })
  /* 写前对账：本章跟前三章比，推的是不是同一条线、做的是不是同一件事（确定性比较，不调模型） */
  const delta = chapterDelta(dir, chapterNumber)
  /* 对账触发时，动笔前先把"这一章要做的那件事"换掉（只调一次小模型，结果缓存）。 */
  const revisedTask = delta.warnings.length ? await reviseChapterTask(dir, chapterNumber, delta.warnings) : null
    // P0-2 创作罗盘：作者意图注入（防跑偏——长期承诺压住模型）
    //   已有书无创作罗盘 → 自动补建模板（不阻塞写章——返回时提示作家填写）
    let authorIntent = isTakeover ? '' : readAuthorIntent()
    let authorIntentCreated = false
    if (!isTakeover && !authorIntent) {
      try { if (ensureAuthorIntent()) { authorIntentCreated = true; authorIntent = readAuthorIntent() } } catch { /* 补建失败不阻塞 */ }
    }
    // 人物库按需装配：命中角色完整卡 + 未命中只列名称（长篇不全塞，注意力聚焦）
    // 修一个一直存在的注入失效 bug：
    //
    //   原来：assembleCharacters(args.requirement)
    //   它按「requirement 里提到的人名」匹配人物卡。而写章时 requirement
    //   通常只是「写第97章」或空字符串，实测：
    //        "写第97章"      → 72 字符，0 个人物卡（只有名字列表）
    //        "林哲查账册"    → 679 字符，1 个
    //        "林哲和苏晚对质" → 946 字符，2 个
    //   人物库有 10 个角色 / 3197 字符，写章时用到的最多只有 72 字符。
    //
    //   修法：把**本章细纲**并进匹配文本。细纲里一定写了出场人物
    //        （第96章细纲就写着「收口台词（丙十七或宋昭）」），
    //        这是最可靠的「本章要谁出场」信号。chapterPlan 在 L144 已读出。
    const charactersInjected = isTakeover ? '' : assembleCharacters(
      (args.requirement || '') + '\n' + (chapterPlan || '')
    )
    // 伏笔防遗漏：写章前检查"该回收的 + 超期未回收的"——存在则注入提醒，
    //   模型写章时主动点破/回收（不靠助手记得调 check——防伏笔多时遗漏）
    const fsCheck: { due: { line: string }[]; overdue: { line: string }[] } = isTakeover
      ? { due: [], overdue: [] }
      : checkForeshadows(chapterNumber)
    const dueForeshadows = fsCheck.due.filter((f) => !fsCheck.overdue.includes(f))
    const foreshadowNote = (dueForeshadows.length > 0 || fsCheck.overdue.length > 0)
      ? `【伏笔提醒（写章必须处理——点破/回收，别让读者等太久）】\n${[
          ...fsCheck.overdue.map((f) => `⚠️ 超期未回收：${f.line}`),
          ...dueForeshadows.map((f) => `🔔 本章该回收：${f.line}`),
        ].join('\n')}\n`
      : ''

    // 知情状态注入（把时间线接进写章链路）
    //
    //   为什么加：时间线里 700 多条 knowledge 记录（谁在第几章知道了什么），
    //   但以前写章 prompt 里**一次都没读过它**（readTimeline 在这里是 0 次）。
    //   结果就是：状态数据建好了，助手写章时看不见，等于白建。
    //
    //   注什么、注多少：
    //   · 只注 knowledge 类（event/char_state 已经在"前情摘要"和"人物库"里了）
    //   · 每章之前的：取条数最多的 4 个角色 × 各自最近 4 条（越近越相关）
    //   · 每章之后的：同样取法——这一栏是**防说漏**用的，比前一栏更重要
    //   · 全部塞进去会几万字，所以必须截。没记录就整段不出现。
    const buildKnowledgeNote = (ch: number): string => {
      try {
        // 去重：改用 novel-core 的 readKnowledgeEvents / pickByEntity
        const kn = readKnowledgeEvents()
        if (!kn.length) return ''
        const pick = (rows: ReturnType<typeof readKnowledgeEvents>) => pickByEntity(rows)
        const known = pick(kn.filter((e) => Number(e.chapter) < ch))
        // 必须严格大于 ch：本章（=ch）的 knowledge 就是**这一章要写的答案**，
        //   注进去等于把答案先给模型看。实测时写成 >=，结果第151章自己的三条
        //   knowledge 全被列进了"还没轮到的"栏里。
        const unknown = pick(kn.filter((e) => Number(e.chapter) > ch))
        let out = ''
        if (known.length) {
          out += '【截至上一章，主要人物已经知道的（他可以用这些话、下这些判断）】\n'
          for (const g of known) {
            out += `${g.name}：\n`
            for (const e of g.list) out += `  · ${e.change}\n`
          }
          // 换视角章的保护：上面按"条数最多"选角色，所以老主角永远排前面。
          //   写"多年以后"那种换主角的章时，这一栏会全是老角色的信息，反而干扰。
          //   不硬筛（没法可靠判断本章谁出场），改成明确告诉模型可以忽略。
          out += '★ 以上按信息量排序，不是本章出场名单。本章视角人物不在这几位的，只取相关的用，其余忽略。\n'
        }
        if (unknown.length) {
          out += '\n【还没轮到他们知道的（后面章节才发生）——★别让任何人说漏，也别让人物用上他还不该知道的信息】\n'
          for (const g of unknown) {
            out += `${g.name}：\n`
            for (const e of g.list) out += `  · ${e.change}\n`
          }
        }
        return out ? out + '\n' : ''
      } catch {
        return ''
      }
    }
    const knowledgeNote = isTakeover ? '' : buildKnowledgeNote(chapterNumber)

    // 读到这里的人先看这段，能省你半天：
    //
    //   **下面这段 prompt 只在「直写模式」生效** —— 也就是调用时**没传 text 参数**，
    //   工具自己调 deepseek 写正文的情况（见下方 `if (confirmedText) {...} else { deepseek({system, prompt}) }`）。
    //
    //   而助手（WuQiao 里的写章 agent）是**接管模式**：它自己写正文，用 text 参数传进来落盘。
    //   也就是说，**这段 prompt 里写什么，助手都看不到。**
    //
    //   所以：任何"要影响助手输出"的东西，加在这里都是白费。
    //   要影响助手，只有四条路：
    //     ① novel_read_state 的返回值（AGENTS.md 要求它动笔前调）
    //     ② AGENTS.md（每轮注入）
    //     ③ 细纲.md（它自己读）
    //     ④ novel_search_knowledge 的返回
    //
    //   这个错 一天内犯了两次：
    //     · 先把 knowledge 注入加进这段 prompt（对助手零作用）
    //     · 又把前情摘要压缩 + 重排位置加进这段 prompt（同样零作用）
    //   同类断层现在有量具了：`npm run audit`（`scripts/audit-wiring.cjs`）
    //     会报「导出了没人调 / 写了没人读 / 文档点名但文件不存在」这几类，
    //     不用再靠人记得去查。
    //
    //   这段 prompt 现在还有用吗？有 —— 直写模式（不传 text）仍然走它，
    //     而且这里的段序设计（视角渗透在前、最近章节正文靠后）就是 lost-in-the-middle 的缓解策略，
    //     read_state 那边也按同样思路排了（见 novel_read_state.ts 的注释）。
    // 书名取**当前书的目录名**，不是 process.cwd() 的名字 ——
    //   serve 的 cwd 现在固定成书库根（"小说"），照 cwd 取会把书名写成「小说」。
    //   projectDir() 优先读 ~/.wuqiao/current-book.json，拿到的才是真正那本书。
    let bookName = '本书'
    try {
      // projectDir() 优先读 ~/.wuqiao/current-book.json（serve 的 cwd 是书库根，不是书）
      bookName = path.basename(projectDir())
    } catch {
      bookName = path.basename(process.cwd())
    }
    const prompt = isTakeover ? '' : `写《${bookName}》第${chapterNumber}章${target > 0 ? `（约${target}字）` : ''}。

${styleRules()}

【节奏要求（业界标准——必须遵守）】
- 黄金三章：第1-3章完成 核心设定+核心矛盾+首个爽点（约6000-10000字）
- 爽点密度：每 1000-2000 字一个情绪波动点（升级/打脸/反转/紧张/甜）
- 章尾钩子：必须留悬念（铺垫式——读者已预期，非低级悬念"主角死了？"）
- 高潮间隔：按**细纲里「节奏位置」那一栏**走
  （小高潮每 2-3 章 / 中高潮每 8-10 章 / 大高潮每卷 30-50 章）。
  ★ 只认这一套章数口径。不要按字数去估算高潮间隔——章数才是作者的实际单位。
- 情绪爆发点（合并 wordflowlab strong-emotion）：每 10-15 章一个情绪锚点（泪点/燃点/虐点——长书不能只有爽没有情绪，情绪锚点是读者记忆点）

【叙述视角·视角渗透（新增——这一条决定读起来像不像人写的）】
整章贴在主视角人物的判断上写：不写"东西什么样"，写"他注意到哪一点、怎么想"。
背景：AI 味的根子是「没有立场」——默认写成中性、临床、谁都能写的客观描述。
同样一个细节，四档渗透，只许写到最深两档：

  · 客观（禁止）    「纸是硬的，比一般的打印纸厚。」
  · 转述（弱）      「他觉得这纸有点厚。」
  · 带口气（要）    「这纸摸着硬得不像话——他店里没进过这种。」
  · 心里话（最好）  「又是这玩意儿。」

三个做法：
1. 每个重要细节后面，追一句这个人对它的判断。不写"他觉得/他感到"，直接给判断本身。
2. 允许他判断错、看走眼、说风凉话。错比准更像人——准是质检报告，错才是人。
3. 身体先于情绪：不写"他有点慌"，写"钥匙插了两次才进去"。

★ 比喻和「不是A，是B」这两样，在本书 lint 里默认报出，但**这里可以用**——只要它有功能：
   空比喻「像命运的齿轮开始转动」  → 删（只抬语气，没画面）
   实比喻「像谁拿拖把草草拖过一遍」 → 留（有画面、有人的手）
   空转折「这不是失败，而是成长」  → 删（假深刻）
   真判断「不是修养，是毛病」      → 留（人物自嘲，有立场）
   判据一句话：删掉它，读者会不会少看到这个人的一样东西？会 → 留。

★ 不许全员一个口气。本章出场几个人，就有几种看事情的方式（见【角色语气档案】）。

${planNote}${foreshadowNote}${kbContext ? `【知识库检索（与本章相关的高价值设定/伏笔——优先参考）】\n${kbContext}\n` : ''}${materialContext ? `【本书素材库（作家亲手填的专属细节——这本书"只有你会这样写"的部分；用到细节时必须真实具体，允许直接采用，不要换成语料平均值）】\n${materialContext}\n` : ''}

【世界观·完整设定（金手指/核心规则必须遵守）】${smartTruncate(worldbuilding, 3500)}

【人物库（按需装配——本章相关角色完整，其他角色仅列名称）】${charactersInjected || smartTruncate(characters, 2500)}

${voiceProfileText ? `【角色语气档案（从已写章节统计出来的腔调——AI 味的第一来源是"所有人说话一个样"，对白必须按各自的档案写）】\n${voiceProfileText}\n` : ''}
【更早的章（逐字正文够不到的部分——每章一句，只作衔接参考，不要复述）】${briefSummaries || fallbackSummaries || '（前面没有更早的章）'}

${resumeHint ? resumeHint + '\n' : ''}${boardText ? boardText + '\n' : ''}${styleMemory ? `【文风记忆（作家确认的写作偏好/改稿学习/优质段落——L4 优质段落是笔力示范：模仿其笔力（动词/细节/节奏），不是抄内容——必须遵守）】\n${styleMemory}\n` : ''}${authorIntent ? `【创作罗盘（作者意图——整本书的长期承诺——写章必须服务它，偏离它的情节要警惕）】\n${authorIntent}\n` : ''}${styleRulesBook ? `【本书写法（拆书得来——落笔方式照它，内容照细纲）】\n${styleRulesBook}\n` : ''}${delta.block ? delta.block + '\n' : ''}${revisedTask ? `【本章要求已按对账修正】上一版要做的事和前面重复了，这一版**必须写这一件**：${revisedTask.task}（${revisedTask.why || '换人、换代价或换信息'})\n` : ''}★只准用上面注入的人物库/前情摘要/世界观信息写本章，不准凭空发明关键设定（动笔前在心里核对一遍，直接写正文）

${knowledgeNote}
【最近章节正文（要接着这里写——位置靠后是有意的：上下文末尾的注意力最强）】${recentText}

【本章要求】${args.requirement || '推进主线，留章末钩子'}

新增【网文层硬要求】（依据：51章爆款实测 + novel-pacing skill）

**1. 章末必须落一个断章钩子，而且你得知道它是哪一类。**
  六类（挑具体那一个，不要笼统写"留悬念"）：
    悬念类 关键信息即将揭露 / 意外人物出现 / 真相即将浮出 / 危机即将爆发 / 秘密即将暴露
    危机类 生死关头 / 强敌降临 / 陷阱触发 / 计划失败 / 背叛发生
    反转类 身份即将揭露 / 真相反转 / 敌友转换 / 局势逆转 / 意外变故
    期待类 即将突破 / 宝物即将到手 / 比赛结果 / 考核成绩 / 表白回应
    情感类 情感爆发 / 误会即将解开 / 重逢离别 / 牺牲 / 告白回应
    信息类 重大消息 / 阴谋揭露 / 世界观重大信息 / 前世记忆觉醒 / 系统提示音
  强度：弱（日常章）/ 中（普通章）/ 强（关键章）/ 超强（卷末·大转折）
  ★ 不许与上一章同一类。连续几章都是"悬念类"，读者会训练出"章末那句可以跳过"。

**2. 上一章的钩子，必须在本章前 1/3 处被碰到（回收或推进）。**
  连续 3 章只设不收 = 读者失去信任。这比文笔差更致命。
  怎么判断：翻一下上一章结尾那句，看它在本章前半段有没有被回应。

**3. 这一章靠哪种信息差驱动？一种都没有 = 这章没理由被读。**
    读者知道·角色不知道 → 戏剧张力（★信息必须带威胁性，单纯的秘密不造张力）
    角色知道·读者不知道 → 悬念钩（★你自己必须清楚答案，否则读者觉得被骗）
    读者和角色都不知道 → 同步揭秘（★必须提前埋线索，否则叫硬编不叫反转）
    多角色信息博弈     → 上帝视角看棋局（★每个角色分配独特信息）

**4. 信息密度：本章新信息 1-2 个，回收旧信息 1-2 个。**
  全是新信息读者消化不了；全是旧信息读者觉得水。

**5. 句长这件事，别刻意。**
  → **这一句该多长就多长**，不要为了"参差"去拆句；动作不要堆；对白该多写就多写。
  → 这是提示，不是配额。不要倒过来变成"每段必须有长句"。
  → 想知道当前偏差具体是多少，跑 novel_pacing{action:'book'} 或 'chapter'——
    它读 tools/baselines/文风基线.json 的真值来比，不会给出过期数字。

【结算表（正文写完后输出——只输出 JSON，不要任何其他文字）】
正文写完后，另起一行，严格按此格式输出本章状态变更（没有变化就输出空数组）：
===结算表===
{"characters":[{"name":"角色名","change":"状态变化（旧→新，如：位置：归墟港→王都）","confidence":0.9}],"newCharacters":[{"name":"新角色名","info":"30字内定位","confidence":0.9}],"world":[{"type":"new_location|faction|rule|info","content":"20字内","confidence":0.9}],"foreshadows":[{"name":"伏笔名","content":"伏笔内容","recycleChapter":0,"confidence":0.9}],"recycledForeshadows":[{"name":"本章点破/回收的伏笔名"}],"knowledge":[{"name":"角色名","knows":"他这一章新知道了什么","confidence":0.9}],"timeline":[{"event":"关键事件，20字内"}]}
===结算表结束===

★ 关于 knowledge（新增）：记「谁在这一章知道了本来不知道的事」。
  比 timeline 更重要——写后面章节时，判断"这个人物此刻能不能说这句话"靠的就是它。
  只记**这一章新获得**的，不要把人物所有已知倒一遍；没变化就给空数组 []。
★ name 必须是本章真实出场的人物名。不许填物件或概念（"册子""红名册""他"都不行）。

【数据完整性自检】
如果你看到上面某一段写着「（暂无）」「（暂无正文）」，或者明显很短：
先在那儿写一行「⚠️数据缺失：xxx」，然后**只基于你真正看到的内容写**。
★ 宁可交一份带缺口的章，也不要自己补编一个看起来完整的故事。
（实测教训：上下文全空时模型不会报错，它会编一整章虚构角色，而所有格式指标都是满分。）`

    // V61: 流式写章 + 进度文件（UI 轮询显示"正在写章… 已写 X 字"）
    // 不要在这里再 `const fs/path = require(...)`：函数作用域里一声明就遮蔽了文件顶部的
    //   ESM import，而下面几行在声明之前就用 path → 命中 TDZ，报
    //   "Cannot access 'path' before initialization"（书名兜底那条 catch 里正是这样炸的）。
    const progressFile = path.join(chapterDir(), '.writing-progress.json')
    let lastWrite = 0
    const writeProgress = (accText: string) => {
      try {
        const now = Date.now()
        if (now - lastWrite < 300) return  // 节流：300ms 一次
        lastWrite = now
        fs.writeFileSync(progressFile, JSON.stringify({ written: accText.length, target }), 'utf-8')
      } catch { /* 忽略 */ }
    }
    // 进度文件仅流式生成时使用（确认文本直接落盘，无进度可写）
    if (!args.text) { try { fs.writeFileSync(progressFile, JSON.stringify({ written: 0, target }), 'utf-8') } catch {} }

    // 重写确认落盘：传了 text（作家确认后的新版本）→ 跳过 LLM 正文生成，直接用该文本
    //   （修复矛盾：作家已确认新版本，工具却重新调 LLM 生成一遍、覆盖确认稿）
    //   摘要链/回灌仍执行（状态维护必需——重写后新设定要回灌进状态文件；novel-core 已做条目级去重，不会重复追加）
    const confirmedText = args.text ? args.text.trim() : ''
    const injectWarnings: string[] = []
    let text: string
    // P0-1 结算表模型写章时声明的状态变更——回灌按它执行（比写后提取可靠）
    let settlement: SettlementState | null = null
    if (confirmedText) {
      text = confirmedText
      // 接管模式：结算表由会话模型随正文一起提供——不再调 LLM 提取
      if (args.settlementJson && args.settlementJson.trim()) {
        settlement = tryParseSettlement(args.settlementJson)
      }
    // 注入体检（防「模型自己编」）
    //
    //   背景：上一轮花三次 LLM 的钱才发现——上下文为空时，模型不会报错，它会编。
    //   实测：大纲空、细纲空、摘要空，只有正文读到东西 → 模型编了一整章虚构角色。
    //   而所有填充率指标都是满的（12/12 栏），看起来完美。
    //
    //   所以这里在调 LLM 之前先自己检查一遍：关键注入段是不是空的。
    //   空的不拦，但要把话说出来——不要让模型成为唯一发现「数据没进来」的人。
    } else {
      const raw = (await deepseek({
        system, prompt,
        purpose: 'writing',
        // 不传温度：novel-core 按模型适配
        //   （deepseek 0.8 / kimi-k2.5、2.6 官方固定思考 1.0、非思考 0.6 / k3 无温度）。
        maxTokens: Math.min(32000, Math.max(4000, target > 0 ? target * 3 : 8000)),
        onDelta: writeProgress,
      })).trim()
      // 剥离结算表块（正文神圣——结算表是附加声明，落盘前去掉；模型没输出/格式乱→全文当正文）
      const settlementMatch = raw.match(/===结算表===([\s\S]*?)===结算表结束===/)
      if (settlementMatch) {
        text = raw.slice(0, settlementMatch.index).trim()
        settlement = tryParseSettlement(settlementMatch[1])
      } else {
        text = raw
      }
    }

    // 注入体检只在直写模式有意义：接管模式下这些「注入」本来就不发生（正文是模型自己写的）
    if (!isTakeover) {
      if (!chapterPlan || chapterPlan.trim().length < 30) injectWarnings.push("本章细纲过短或为空（<30字）")
      if (recent.length === 0) injectWarnings.push("最近章节正文为空——模型没有任何前文可对照")
      if (!briefSummaries && !fallbackSummaries) injectWarnings.push("远章摘要为空——跨章衔接靠模型猜")
      if (!charactersInjected || charactersInjected.trim().length < 50) injectWarnings.push("人物库注入过少（<50字）——角色可能变成通用模板")
      if (!styleMemory || styleMemory.trim().length < 50) injectWarnings.push("文风记忆为空——文风只能靠 AGENTS.md 的通用规则")
      if (injectWarnings.length > 0) {
        console.warn("[novel_write_chapter] 注入不完整，模型可能自行编造：\n  - " + injectWarnings.join("\n  - "))
      }
    }

    /* 设定厚度：这一章的细纲里有多少"能对上的东西"（金额/日期/时间/带量词的数量）。
     *   接管模式下更要报——因为正文由模型写，细纲薄的时候它只能自己发明细节，
     *   发明出来的就是读者眼里的废话。实测：薄设定 600 字要求写出 918 字，厚设定 637 字。 */
    const thickness = checkPlanThickness(chapterNumber)
    if (thickness.count < 3) {
      injectWarnings.push(
        `本章细纲只有 ${thickness.count} 个具体物（要 ≥3）——这一章会靠"编"来填，编出来的就是废话。` +
        '补三个能对上的：欠多少钱 / 欠条放了多久 / 几点要去哪 / 谁的什么东西在谁手上。',
      )
    }

    try { fs.unlinkSync(progressFile) } catch {}  // 完成——删进度文件

    /* 长度门槛：判的是**这一章**够不够 300 字，不是这一段。
     *   分段写时前面几段已经落进文件，所以要把已有长度加进来算，
     *   否则最后一段只有 276 字就会被当成"生成异常"。 */
    const existingLen = (() => {
      if (args.append !== true) return 0
      try {
        const f = chapterWriteFile(chapterNumber).file
        return fs.existsSync(f) ? fs.readFileSync(f, 'utf-8').length : 0
      } catch { return 0 }
    })()
    /* 门槛分两种：
     * · 普通写章：整章至少 300 字（分段写要把已落盘的长度算进来）。
     * · 接管模式：作者给的稿可能只有四五百字，模型润色后常常比原稿短一点。
     *   拿 300 的绝对线去卡它，等于"稿子短就永远存不下"——按原稿比例判，
     *   下限仍留 120 字，防止模型只回一句就算完工。 */
    const sourceLen = isTakeover ? (args.text as string).trim().length : 0
    const minChars = isTakeover ? Math.max(120, Math.round(sourceLen * 0.6)) : 300
    if (text.length + existingLen < minChars) {
      throw new Error(
        `生成异常（本段${text.length}字 + 已有${existingLen}字，不足 ${minChars}${isTakeover ? `（原稿 ${sourceLen} 字）` : ''}），未保存`,
      )
    }

    // 占位符/未完稿检测（webnovel-writer placeholder-scan 同款）：保存前检查——
    //   防"假章节"落盘（模型输出"（此处省略战斗描写）"/TODO 之类占位符直接存成正文）。
    //   检测到 → 不落盘，返回 blocked（助手可见——反静默兜底：失败可见不吞错）
    const placeholders = detectPlaceholders(text)
    if (placeholders.length > 0) {
      try { fs.unlinkSync(progressFile) } catch {}
      // 这里以前引用 styleCheck.pass，而 styleCheck 要到下面才声明 → TDZ ReferenceError。
      //   唯一守住「假章节落盘」的闸门自己先炸，返回给助手的是初始化错误而不是 状态:'blocked'。
      //   就地算，不依赖下文。
      const phStyle = checkStyle(text) as {
        pass: boolean; problems: string[]; motionDensity: number; freeIndirectPct: number
      }
    return JSON.stringify({
        章节号: chapterNumber,
        状态: 'blocked',
        原因: `检测到${placeholders.length}处占位符/未完稿标记（未保存）：${placeholders.join('、')}`,
        建议: '请重新生成本章，或移除占位符后手动确认保存（重写确认稿同样会被检查）',
        // 体检只报事实，不下判决——比例不是判据
        体检: phStyle.pass ? '无越界项' : {
          动作密度: phStyle.motionDensity,
          自由间接占比: phStyle.freeIndirectPct,
          具体问题: phStyle.problems,
        },
      }, null, 2)
    }

    // 落盘前规则扫描（advisory，不阻断；InkOS 11条零LLM成本规则——禁词/比喻全禁/排比否定/计数一致性等）：
    //   advisory 非阻断——警告落盘到 章节内容/.lint-第N章.json 并返回给助手；
    //   助手收到 Tier1 级警告应自行定点修正后重新提交 text（spot-fix，绝不整章重写）
    let lint: { pass: boolean; warnings: { rule: string; hits: string[] }[] } = { pass: true, warnings: [] }
    /* 人名核对：正文里出现的人名，必须来自人物库 / 本章细纲 / 结算表。
     *
     * 为什么加（实测两次）：细纲里只写"他"，模型就自己造名字——
     *   一次造出「周沉」，一次造出「沈迟」（应为沈昼），地名也顺手改成了「司命阁」。
     *   这类错读者一眼看出，但工具原来完全不报。
     *
     * 判据取窄：只查**说话标签前的 2-4 字**（"沈迟说""老陶问"这种位置），
     *   不在名单里就当疑似造名报出来。advisory，不阻断。
     */
    let nameIssues: string[] = []
    try {
      const roster = new Set<string>()
      const addName = (s?: string) => { const t = String(s || '').trim(); if (t && t.length <= 6) roster.add(t) }
      for (const m of (characters || '').matchAll(/^##\s*([^\n（(]{1,6})/gm)) addName(m[1])
      for (const m of (chapterPlan || '').matchAll(/在场[:：]([^）)\n]+)/g)) {
        for (const n of m[1].split(/[、，,／/\s]+/)) addName(n)
      }
      for (const m of (chapterPlan || '').matchAll(/出场人物[:：]([^\n]+)/g)) {
        for (const n of m[1].split(/[、，,／/\s]+/)) addName(n)
      }
      for (const c of (settlement?.characters || [])) addName(c.name)
      for (const c of (settlement?.newCharacters || [])) addName(c.name)

      const seen = new Set<string>()
      /* 常见副词/否定字：它们会粘在人名后面（"老陶没答"会切成「老陶没」），
       *   所以候选名先去掉这些尾巴再看名单。 */
      const TAIL = /[没不却仍还也已正才再又都就便倒竟更最太很小大低轻沉慢快]/
      const known = (s: string) => {
        if (roster.has(s)) return true
        for (let i = 0; i < 2; i++) {
          if (TAIL.test(s.slice(-1))) s = s.slice(0, -1)
          else break
          if (roster.has(s)) return true
        }
        return false
      }
      for (const m of text.matchAll(/([\u4e00-\u9fa5]{2,4})(?=[说道问答喊叫])/g)) {
        const n = m[1]
        if (known(n)) continue
        /* 两道过滤，否则"上个月说""指了指那""他不说""我知道"这种也会被当成名字：
         *   ① 候选里不许有虚词/量词/方位字/代词（的了一这个是就都在有个上下里外和与也都还又才却便把被给让对从到很太更最些点样来去起出过开么呢吧啊我你他她它忽知想觉）。
         *   ② 真名字在一章里会反复出现；只出现一次的短语多半是切错了。 */
        if (/[的了一这个是就都在有个上下里外和与也都还又才却便把被给让对从到很太更最些点样来去起出过开么呢吧啊我你他她它忽知想觉看说问答那这]/.test(n)) continue
        // "那头""这边"这类指代不是名字
        if (/^(?:那头|这头|那头儿|这边|那边|里头|外头|上头|下头)$/.test(n)) continue
        if ((text.split(n).length - 1) < 2) continue
        seen.add(n)
      }
      if (seen.size) {
        nameIssues = [...seen].map((n) => `「${n}」不在人物库/细纲名单里（疑似自己造的名字）`)
      }

      /* 称呼里的姓也要核：模型常常不让人物开口，而是用「周先生」「李科长」把新名字塞进来
       *   （实测 08B 就造了个「周先生」，而全篇没有一句「周沉说」，上面那条抓不到）。 */
      const rc = /^[\u4e00-\u9fa5]{2,3}$/
      const surnames = new Set<string>()
      for (const n of roster) if (rc.test(n)) surnames.add(n[0])
      for (const m of text.matchAll(/([\u4e00-\u9fa5])(?=先生|小姐|师傅|老师|大夫|科长|处长|队长|老板|主任)/g)) {
        const s = m[1]
        if (/[老小阿大]/.test(s)) continue          // 老陶/小周/阿棠 这类前缀不是姓
        if (surnames.has(s)) continue
        if ([...seen].some((n) => n.startsWith(s))) continue
        seen.add(s + '先生/师傅…')
      }
      if (seen.size) {
        nameIssues = [...seen].map((n) => `「${n}」不在人物库/细纲名单里（疑似自己造的名字）`)
      }
    } catch { /* 核对失败不影响写章 */ }

    try {
      /* 人称口径从细纲来：细纲点名第一人称就必须是"我"开头；没写就默认第三人称限知（和 L0 同一条）。
         不传 expectedPerson 时 lint 只判"我/他 混着用"，不会把整章第三人称当成漂移。 */
      const expectedPerson = /第一人称/.test(chapterPlan || '') ? 'first' : (/第三人称/.test(chapterPlan || '') ? 'third' : undefined)
      lint = lintChapterText(text, { expectedPerson })
      if (!lint.pass) {
        const lintFile = path.join(chapterDir(), `.lint-第${chapterNumber}章.json`)
        fs.writeFileSync(lintFile, JSON.stringify({ chapterNumber, date: new Date().toISOString(), ...lint }, null, 2), 'utf-8')
      }
    } catch (e) {
      console.error('[novel_write_chapter] lint 失败(不阻塞):', e instanceof Error ? e.message : String(e))
    }

    // 存在型扫描（穗穗补）：lintChapterText 只查「不该有的」，查不出「该有的没有」。
    //   真人语料里「口语颗粒」是 0.77~1.24 处/千字；比它少得多就说明这一段"太平滑"。
    //   比较对象只有真人语料。本书自己写出来的数不参与（那是 AI 稿，不是标准）。
    //   advisory 非阻断，与上面同一份 .lint-N章.json 合并落盘。
    let voice: { pass: boolean; warnings: unknown[]; watch: unknown[] } = { pass: true, warnings: [], watch: [] }
    try {
      voice = lintHumanVoice(text)
      if (!voice.pass || voice.watch.length) {
        const lintFile = path.join(chapterDir(), `.lint-第${chapterNumber}章.json`)
        const prev = fs.existsSync(lintFile) ? JSON.parse(fs.readFileSync(lintFile, 'utf-8')) : {}
        fs.writeFileSync(lintFile, JSON.stringify({
          chapterNumber, date: new Date().toISOString(),
          ...prev,
          存在型: { pass: voice.pass, warnings: voice.warnings, watch: voice.watch },
        }, null, 2), 'utf-8')
      }
    } catch (e) {
      console.error('[novel_write_chapter] 存在型扫描失败(不阻塞):', e instanceof Error ? e.message : String(e))
    }

    /* 红线扫描—— 细纲里机器能验的那部分。
     *
     * 实拍教训：配额版第一章把「霜字写什么」换掉了，lint 只查句法、checkStyle 只查节奏，
     *   没有一把尺子量「细纲说的事发生了没有」。但红线里有一类不用模型判断：
     *     禁用词（正文里出现就算错）/ 唯一数字（这章只许一个数，出现别的就是作者算错了）。
     * 细纲没写这两栏时不假装检查过（checked=false）——**假绿比不查更糟**。
     * advisory 非阻断，进 注入警告，让助手自己决定改不改。
     */
    let redline: { pass: boolean; problems: string[]; checked: boolean } = { pass: true, problems: [], checked: false }
    try {
      redline = redlineCheck(text, chapterPlan || '')
      if (!redline.pass) {
        const lintFile = path.join(chapterDir(), `.lint-第${chapterNumber}章.json`)
        const prev = fs.existsSync(lintFile) ? JSON.parse(fs.readFileSync(lintFile, 'utf-8')) : {}
        fs.writeFileSync(lintFile, JSON.stringify({ ...prev, 红线: redline }, null, 2), 'utf-8')
      }
    } catch (e) {
      console.error('[novel_write_chapter] 红线扫描失败(不阻塞):', e instanceof Error ? e.message : String(e))
    }

    /** 连贯体检的**机器层**：已死角色复现 / 说话的人没进人物库。
     *  以前这是「助手记得去调 novel_consistency」的事，它不记得就没人查；
     *  现在写完这一章当场扫一遍，只花 CPU 不花 token，结果直接进返回体。 */
    let consistency: { problems: string[]; soft: string[]; checked: Record<string, boolean>; notes: string[] } = { problems: [], soft: [], checked: {}, notes: [] }
    try {
      consistency = quickConsistency(projectDir(), chapterNumber, text)
    } catch (e) {
      console.error('[novel_write_chapter] 连贯体检失败(不阻塞):', e instanceof Error ? e.message : String(e))
    }

    /* 文风体检—— 查「废话多」的直接原因。
     *
     * 用户的原话：「废话都特别多」「一步一步，走了多少步也要说」。
     * 量化之后根因是：AI 只会「直接引语 + 客观动作」，不会「自由间接引语」。
     *   动作密度   真人 0.20 / AI 0.38~0.46
     *   自由间接   真人 10%  / AI 1~2%
     *
     * advisory 非阻断（跟上面 lint/voice 一致）—— 但**必须出现在返回里**，
     * 否则助手永远不知道自己写成了舞台剧本。收到后定点修，不要整章重写。
     */
    let styleCheck: { pass: boolean; problems: string[]; motionDensity: number; freeIndirectPct: number; dialoguePct: number } =
      { pass: true, problems: [], motionDensity: 0, freeIndirectPct: 0, dialoguePct: 0 }
    try {
      /* 体检对象改成「整章」而不是「这一段」。
       *
       * 分段写的时候 `text` 只是刚写的那一段，前几段已经在 章节内容/第N章.md 里。
       * 拿最后一段去算，会得出吓人的假数：第 4 章末段是"哑口。陈默在心里念了一遍…"
       * ——那段本来就没有引号对话，于是「对话句占比 0%」；动作密度也被末段的
       * 静态叙述拉低。同一份返回里 `文风扫描`（对全文算的）报 14.9 字/句，
       * 两套数字对不上，作者会以为是工具坏了。
       *
       * 读一遍当前章文件拼上本段，体检和扫描就都对着同一份文本了。 */
      const fullForCheck = (() => {
        try {
          const f = chapterWriteFile(chapterNumber).file
          const prev = fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : ''
          return prev.trim() ? `${prev.trim()}\n\n${text}` : text
        } catch { return text }
      })()
      styleCheck = checkStyle(fullForCheck) as typeof styleCheck
      if (!styleCheck.pass) {
        const sf = path.join(chapterDir(), `.stylecheck-第${chapterNumber}章.json`)
        // ver:2 = 判定项只含「连续动作 / 象征收尾」两条站得住的规则起
        //   再加一类「常识」：电动车突突突这种，见 novel-core 的 lintCommonSense）。
        //   版本号不进位，是因为读方只认 ver===2；加的是**新增判定项**，旧文件照样能读。
        // 读方（read_state 的「上一章体检」）靠这个字段拒收旧格式里已作废的判定。
        fs.writeFileSync(sf, JSON.stringify({ ver: 2, chapterNumber, date: new Date().toISOString(), ...styleCheck }, null, 2), 'utf-8')
      }
    } catch (e) {
      console.error('[novel_write_chapter] 文风体检失败(不阻塞):', e instanceof Error ? e.message : String(e))
    }

    /* 写后只记实际字数实拍结论）。
     *
     * 实拍数据：同一份 L0 + 锚点，deepseek-flash 单次只出 1700 字上下；
     *   提示里写「2500 字」它给不到，改句法能把均句长从 17.9 拉到 23.7，
     *   但「≤8 字短句占比」和「对话占比」改不动 —— 因为那是**内容量**的问题，不是句法问题。
     * 所以这里不再拿字数当判决：正常写章只回实际汉字数，不报差额、不提示补字数。
     *   接管模式仍按作者给的原稿/目标算增减，因为那是显式改写要求。
     */
    const quota: { target?: number; actual: number; gap?: number; note: string } = (() => {
      const han = (text.match(/[\u4e00-\u9fa5]/g) || []).length
      /* 接管模式不做"细纲配额"对账：原稿多少字才是基线，写的是"这一稿相对原稿增减多少"。
       * 偏离三成以内视为正常（润色本来就会小幅伸缩），超过才提示确认意图。 */
      if (isTakeover) {
        const delta = han - takeoverSource
        const drift = takeoverSource > 0 ? Math.abs(delta) / takeoverSource : 0
        const sign = delta >= 0 ? '+' : ''
        /* 三种意图三种判据：润色看偏离，扩写看够不够目标，精简看压没压下来。
         * 只有真的偏了才说话——润色时码 249 字写成 249 字是正常的，不该弹提示。 */
        const note =
          intent === 'expand'
            ? (han < target * 0.8
              ? `扩写目标 ${target} 字，这一稿 ${han} 字，差 ${target - han} 字。短稿扩写要补场景或补细节，不是把现有句子拉长。`
              : '')
            : intent === 'condense'
              ? (han > takeoverSource * 0.85
                ? `精简目标是把 ${takeoverSource} 字压下来，这一稿 ${han} 字（${sign}${delta}），几乎没减。要删哪类内容，在要求里点明。`
                : '')
              : (drift > 0.3
                ? `原稿 ${takeoverSource} 字，这一稿 ${han} 字（${sign}${delta}）。幅度超过三成，确认是不是你要的改写；要特定幅度就写明目标字数。`
                : '')
        return { target, actual: han, gap: target - han, note }
      }
      /* 正常写章不再拿固定篇幅当目标：写够这一章的事就停。
         只回实际汉字数，不报差额，也不提示"补齐字数"。 */
      return { actual: han, note: '' }
    })()

    // 修 P1 级 bug（助手体检发现）：
    //
    //   原来顺序是：
    //     L489  saveChapter(chapterNumber, text)          ← 先落盘
    //     L496  const isRewrite = fileExistsForChapter()  ← 后判断
    //   保存之后文件**必然存在** → `isRewrite` **恒为 true**。
    //   实测（助手）：新写第 3 章，返回「这是重写第3章」。
    //   连带影响：新章也走 upsertSummary / clearChapterReflow 那条重写分支，
    //            摘要 upsert 会去"替换"一条不存在的摘要。
    //
    //   修法：把「这章之前存不存在」的判断**提到落盘之前**。
    const isRewrite = fileExistsForChapter(chapterNumber) && args.append !== true

    // 写盘前内容检查（防"非正文被当成正文"）
    //
    // 【为什么加】
    //   实测事故：22:30 那本新书，助手正常写完了 2348 字符的第1章；
    //   但界面一直显示"正在新建书"，作者以为卡住了，就往对话框里打了一段
    //   「测试文本，仅用于检查工具是否已重新加载…」想试探工具是否活着。
    //   由于当时正在"写章"上下文里，助手看不到"这是测试"的意图，
    //   就把那 330 字当正文落盘了 —— **覆盖掉刚写好的 6.3KB 正文**。
    //   摘要也一起被写成"工具重载测试…"。
    //
    // 【设计依据】
    //   AWS Bedrock Guardrails 的 "pre-commit hook model"：
    //     "Validates all AI-generated changes before they are persisted"
    //   同文强调：agent 循环里**不必校验每一步推理**，只在"写文件"时校验。
    //   所以这里只做一件事：落盘前看一眼内容像不像正文。
    //
    // 【为什么分三级、且 1 级只警告不阻止】
    //   文献里关于误报的结论很明确：
    //     "False positives... steal attention from genuine threats,
    //      create fatigue, and erode trust in the very systems designed to protect"
    //   → 误报会腐蚀信任。所以：
    //     1 级（可疑）**照写**，只在返回里加警告——宁可漏，不误伤；
    //     2 级（极度可疑）才拒写，且条件设得极严（正常小说不可能触发）。
    // 分段写时按「一段」的体量判（60 汉字），整章一次写完按「一章」判（100 汉字）
    const segMinHan = args.append === true ? 60 : 100
    const contentCheck = checkSuspiciousContent(text, segMinHan)
    if (contentCheck.level >= 2) {
    return JSON.stringify({
        结果: '⚠ 已阻止写入——这段内容不像正文',
        原因: contentCheck.reasons,
        统计: contentCheck.stats,
        原文长度: text.length,
        原文开头: text.slice(0, 200),
        建议:
          '如果这**确实是**你要的正文（比如故意写的实验性短章），把内容里的可疑部分改掉再提交，' +
          '或者直接把内容写到 章节内容/第' + chapterNumber + '章.md。' +
          '★ 常见误触：在"写章"的上下文里测试工具——随手打的测试话会被当成正文。',
      }, null, 2)
    }

    /* 重写同一章：这一章的旧账要撤（时间线里 chapter=N 的行、摘要里该章一节）。
       否则新正文配旧事实——后面每一章都在读一件已经不存在的事。撤完由回灌重新记。
       顺序：必须在正文落盘成功之后才撤。
         先撤账再 saveChapter 时，写盘失败会留下旧正文与已删的摘要、时间线，
         账稿矛盾且旧账无备份。 */
    let retracted = 0
    /* 对账改过的要求写回细纲：只在第一次写这一章时写回；重写不覆盖（那一版已经定稿） */
    if (revisedTask && !isRewrite) applyRevisedTask(dir, chapterNumber, revisedTask)

    /* ── 分段写：一章分几次落盘 ──
     *
     * 为什么加：一次生成 2,500 字必然往训练分布的平均写法塌回去（这是"一个模子"的第二个原因）。
     *   锚点工作法里"每 500 字重锚一次"原来只是写给模型看的一句建议，工具层没有任何强制。
     *
     * 机制：
     *   · append=true → 把 text 追加到本章末尾（不覆盖）
     *   · 每段结束返回「下一段锚点」= 刚写的这 400 字，模型接着它往下写
     *   · finalize=false 时不做摘要/回灌（那些只在整章结束时做一次）
     *   · 本章旧稿只在**追加序列的第一段**备份一次（靠 .backup/.appending-第N章 标记），
     *     不然分 4 段就留 4 份半截备份
     */
    const appendMode = args.append === true
    const finalize = args.finalize !== false
    if (appendMode) {
      const prevText = (() => {
        try {
          const f = chapterWriteFile(chapterNumber).file
          return fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : ''
        } catch { return '' }
      })()
      if (prevText.trim()) {
        const marker = path.join(chapterDir(), '.backup', `.appending-第${chapterNumber}章`)
        try {
          if (!fs.existsSync(marker)) {
            fs.mkdirSync(path.dirname(marker), { recursive: true })
            const stamp = new Date().toISOString().replace(/[:.]/g, '-')
            fs.copyFileSync(
              chapterWriteFile(chapterNumber).file,
              path.join(chapterDir(), '.backup', `第${chapterNumber}章-${stamp}-分段前.md`),
            )
            fs.writeFileSync(marker, stamp, 'utf-8')
          }
        } catch { /* 备份失败不阻塞写作 */ }
        text = prevText.replace(/\s+$/, '') + '\n\n' + text.replace(/^\s+/, '')
      }
    }

    saveChapter(chapterNumber, text, undefined, appendMode)
    /* 章名落账：细纲里的《章名》写进 chapter-titles.json，章节目录与导出才认它。
       只在缺项时写，不覆盖作者手动改过的名字。 */
    try {
      const planTitle = chapterPlan ? (chapterPlan.match(/《(.+?)》/) || [])[1] || '' : ''
      recordChapterTitle(projectDir(), chapterWriteFile(chapterNumber).name, planTitle)
    } catch { /* 章名记录失败不阻塞写章 */ }

    /* 正文已经落盘，现在才撤这一章的旧账（顺序说明见上面「重写同一章」那段注释）。
       撤账失败不阻塞写作：后面的 upsertSummary / clearChapterEntries 会把该章账目
       改成新版，但要在返回体里如实说出撤账失败（否则旧账残留没人知道）。 */
    let retractNote = ''
    if (isRewrite) {
      try {
        retracted = retractChapterState(dir, chapterNumber)
      } catch (e) {
        retractNote = `⚠ 第${chapterNumber}章的旧账（摘要/时间线）没撤干净：${safeErrorText(e)}。`
          + `后面若出现两份摘要或旧事件仍在，原因在这里。`
      }
    }

    /** 本段是第几段（断点续跑用） */
    let segNow = 1
    // 非收尾段：先不做摘要/回灌，把接续点交还给模型
    if (appendMode && !finalize) {
      const tail = text.slice(-400)
      /* 记住"正在写第几章"——下一段 append 不带 chapterNumber 时要落到同一章（见上面 :250 附近） */
      try {
        const p = path.join(projectDir(), '.wuqiao', 'current-writing.json')
        fs.mkdirSync(path.dirname(p), { recursive: true })
        // 记的不只是章号，还有**写到第几段、多少字**——这是断点续跑的唯一依据：
        //   下一段读到它就知道"前面已经有东西了"，直接从下一段接着写，不重发整章。
        let prevSeg = 0
        try {
          const prevJ = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf-8')) : null
          if (prevJ && prevJ.chapter === chapterNumber && Number.isFinite(prevJ.segments)) prevSeg = prevJ.segments
        } catch { /* 旧的读不出来就从 1 数 */ }
        segNow = prevSeg + 1
        fs.writeFileSync(p, JSON.stringify({ chapter: chapterNumber, segments: segNow, chars: text.length, at: new Date().toISOString() }), 'utf-8')
      } catch { /* 写不进去只是下一段可能落到下一章，不阻塞 */ }
    return JSON.stringify({
        章节号: chapterNumber,
        状态: '已追加（本章未完）',
        当前字数: text.length,
        本段: `第 ${segNow} 段`,
        接续: resumeHint || '（本章从头开始）',
        下一段锚点: tail,
        提示: '接着上面这段往下写 600-800 字，仍以 read_state 里那几行人写原句为语体参照；'
          + '写完全章最后一段时用 append:true, finalize:true 提交（摘要与回灌那时才跑）。',
      }, null, 2)
    }
    if (appendMode) {
      // 收尾：删掉"分段中"标记，让下一次重写正常备份
      try { fs.unlinkSync(path.join(chapterDir(), '.backup', `.appending-第${chapterNumber}章`)) } catch { /* 无标记 */ }
      // 收尾：清掉"正在写第几章"——下一章从头开始
      try { fs.unlinkSync(path.join(projectDir(), '.wuqiao', 'current-writing.json')) } catch { /* 无标记 */ }
    }

    // 重写幂等：指定章号=重写——摘要用 upsert（替换旧摘要）+ 清回灌标记（回灌重新执行，状态文件更新为新版）
    // 章号也可能由 requirement 猜出来，所以不能只看 args.chapterNumber，
    //   于是"自动识别到的重写"走的是新章分支 → 摘要变成纯追加（留下一章两块）、
    //   clearChapterReflow 不执行 → 下一轮 hasChapterReflow 为真 → 重写后的新设定永远不回灌。
    // 判据统一成"这章之前存不存在"（已提到 saveChapter 之前）
    // 接管模式：摘要由会话模型提供（summary ≥20字直接用）——否则回退 LLM 摘要
    const manualSummary = String(args.summary || '').trim()
    const chapterSummary = manualSummary.length >= 20 ? manualSummary : await summarizeChapter(text)
    /* 账本快照：摘要 / 时间线 / 伏笔 / 人物库 / 世界观**五份一起**拍。
       为什么不是只拍时间线（原来是 timelineSnapshot）：
         回灌中途失败时，时间线能回滚、人物库和世界观却留在新值，
         而回执说"状态是旧值"——用户看到的和实际发生的相反。
       为什么拍在"撤账之前"：
         撤账会先删掉这一章的旧摘要/旧时间线。拍在撤账之后回滚出来的是"空章"，
         拍在撤账之前回滚出来的是"上一版完整的账"，信息一点不丢，
         回执只要说清"正文是新的、账还是旧的"就不会误导。
       单份账本几百 KB，五份放内存里，不落盘。 */
    let stateSnapshot: ReturnType<typeof snapshotStateFiles> | null = null
    /* 新章也拍：新章失败时同样会留下"摘要已写、人物库写了一半"的中间态。
       五份文件读一遍是百毫秒级，换的是"要么全成、要么全回到写前"。 */
    stateSnapshot = snapshotStateFiles(dir)
    if (isRewrite) {
      upsertSummary(chapterNumber, chapterSummary)
      clearChapterReflow(chapterNumber)
      // 重写旧章：先清掉该章在时间线里的**全部**旧条目
      //
      //   助手提出的三个洞里最脏的一个（已核实属实）：
      //   原来只 clearChapterReflow（删 reflow 标记），event/char_state/knowledge/foreshadow
      //   全留着 → 回灌重新执行时新内容追加进去 → 同一章两套说法并存。
      //   查询"第N章时谁知道什么"会同时拿到旧版和新版，互相矛盾。
      //   修法：先清空该章所有条目，再让下面的回灌写新的一遍。
      try {
        const cleared = clearChapterEntries(chapterNumber)
        if (cleared > 0) {
          console.log(`[novel_write_chapter] 重写第${chapterNumber}章：清掉该章旧的时间线记录 ${cleared} 条（防新旧两版并存）`)
        }
      } catch (e) {
        console.warn('[novel_write_chapter] 清除旧时间线记录失败（不影响写章）:', e)
      }
    } else {
      /* 新章也走 upsert：appendSummary（纯追加）已并入 upsertSummary 并删除。
         章号被复用、或"自动识别的重写"漏判时，纯追加会留下两块同章摘要。 */
      upsertSummary(chapterNumber, chapterSummary)
    }

    // 细纲标记（Phase A）：该章细纲标记 ✅
    try { markPlanDone(chapterNumber) } catch { /* 无细纲不阻塞 */ }

    // P0.2/P0.3 自动回灌 + 时间线——确定性加固：状态不漂移，黑箱方案）
    // 幂等：时间线里已有"第N章 回灌"标记则跳过（防重跑/重复写同一章）
    // 置信度分流：≥0.8 自动写回人物库/世界观/伏笔.md；0.5-0.8 返回"待确认"（助手展示，作家点头写回）；<0.5 忽略
    let reflowed = { characters: 0, world: 0, foreshadows: 0, timeline: 0 }
    let pendingConfirm: string[] = []
    /* 上次已上报、这次不重复列的条数 / 待确认账本路径（见 persistPendingConfirm） */
    let pendingRepeatNote = ''
    let pendingFilePath = ''
    let reflowFailureNote = ''
    /* 回灌里"已经落到盘上"的账本清单：失败时逐份回滚，并把**实际回滚了哪些**写进回执。
       没有它，回执只能说"大概回滚了时间线"，用户无法判断人物库到底是不是旧值。 */
    const committed: string[] = []
    const step = <T,>(label: string, fn: () => T): T => {
      const out = fn()
      committed.push(label)
      return out
    }
    try {
      if (!hasChapterReflow(chapterNumber)) {
        // P0-1 结算表优先模型写章时已声明状态变更——直接用（比写后提取可靠）
        //   模型没输出结算表/解析失败 → 回退旧提取逻辑（extractChapterState——向后兼容）
        const state = settlement && settlement.characters
          ? settlement
          : await extractChapterState(text, characters, chapterNumber)
        const charWrites = [
          ...(state.characters || []).map((c) => ({ name: c.name, change: c.change, info: c.info, confidence: c.confidence })),
          ...(state.newCharacters || []).map((c) => ({ name: c.name, change: `登场：${c.info}`, info: c.info, confidence: c.confidence })),
        ]
        // 高置信自动写回（每一步都过 step()：失败时才知道该回滚哪几份）
        const highChars = charWrites.filter((x) => x.confidence >= 0.8 && x.name)
        if (highChars.length) reflowed.characters = step('人物库.md', () => writebackCharacters(highChars, chapterNumber))
        const highWorld = (state.world || []).filter((w) => w.confidence >= 0.8 && w.content)
        if (highWorld.length) reflowed.world = step('世界观.md', () => writebackWorld(highWorld, chapterNumber))
        /* 伏笔：埋设 + 回收都落 伏笔.md，合成一步，失败时整份回滚 */
        const highForeshadows = (state.foreshadows || []).filter((f) => f && f.confidence >= 0.8 && f.name)
        const recycled = (state.recycledForeshadows || []).filter((rf) => rf && rf.name)
        if (highForeshadows.length || recycled.length) {
          step('伏笔.md', () => {
            for (const f of highForeshadows) {
              if (addForeshadow(f.name, f.content, chapterNumber, f.recycleChapter || undefined)) reflowed.foreshadows++
            }
            // 伏笔回收闭环：结算表声明"本章点破/回收了哪些伏笔"→ 自动标记 [x]
            //   （模型写章时主动回收——不靠助手手动 recycle；回收失败不阻塞——可能名字不匹配，留给助手确认）
            for (const rf of recycled) {
              if (recycleForeshadow(rf.name) > 0) reflowed.foreshadows++
            }
          })
        }
        /* 时间线：四类条目先算好，再一次性落盘（计数按 appendTimeline 返回值——去重跳过的条目不计入） */
        const timelineWrites: Array<{ type: string; entity: string; change: string }> = []
        for (const ev of (state.timeline || [])) {
          if (ev && ev.event) timelineWrites.push({ type: 'event', entity: '', change: ev.event })
        }
        for (const c of highChars) timelineWrites.push({ type: 'char_state', entity: c.name, change: c.change })
        // knowledge（谁在这一章知道了什么）也进时间线。
        //   原来只写 event/char_state/foreshadow——「谁知道什么」这一型根本没写进去，
        //   而它恰恰是写后面章节时判断"这个人此刻能不能说这句话"的依据。
        //   置信度门槛同 characters（≥0.8 才自动写，低的进待确认）。
        for (const k of (state.knowledge || [])) {
          if (k && k.confidence >= 0.8 && k.name && k.knows) timelineWrites.push({ type: 'knowledge', entity: k.name, change: k.knows })
        }
        for (const f of highForeshadows) timelineWrites.push({ type: 'foreshadow', entity: f.name, change: '埋设' })
        if (timelineWrites.length) {
          step('时间线.jsonl', () => {
            for (const w of timelineWrites) {
              if (appendTimeline({ chapter: chapterNumber, type: w.type, entity: w.entity, change: w.change })) reflowed.timeline++
            }
          })
        }
        // 低置信待确认（0.5-0.8）：算完就落盘，重跑只报没报过的
        pendingConfirm = [
          ...(state.characters || []).filter((x) => x.confidence >= 0.5 && x.confidence < 0.8).map((x) => `角色「${x.name}」：${x.change}`),
          ...(state.newCharacters || []).filter((x) => x.confidence >= 0.5 && x.confidence < 0.8).map((x) => `新角色「${x.name}」：${x.info}`),
          ...(state.world || []).filter((w) => w.confidence >= 0.5 && w.confidence < 0.8).map((w) => `世界观（${w.type}）：${w.content}`),
        ]
        if (pendingConfirm.length) {
          const pending = persistPendingConfirm(chapterNumber, pendingConfirm)
          pendingRepeatNote = pending.repeat > 0
            ? `另有 ${pending.repeat} 条上次已上报、仍未确认（见 ${pending.file}），这次不重复列。`
            : ''
          pendingFilePath = pending.file
          pendingConfirm = pending.fresh
        }
        markChapterReflow(chapterNumber)
        clearReflowFailed(chapterNumber)
      }
    } catch (e) {
      // 回灌失败不阻塞写章，但**整份账本**必须回到回灌前，并留痕让人看得见
      const reason = safeErrorText(e)
      console.error('[novel_write_chapter] 自动回灌失败:', reason)
      markReflowFailed(chapterNumber, reason)
      if (stateSnapshot) {
        const rollback = restoreStateFiles(stateSnapshot)
        const done = rollback.restored.length ? rollback.restored.join('、') : '（无可回滚文件）'
        reflowFailureNote = rollback.failed.length
          ? `⚠ 第${chapterNumber}章的回灌中途失败。已回滚：${done}；回滚失败：${rollback.failed.join('、')}（这几份可能是半新半旧，请备份后手动核对）。`
            + `失败原因：${reason}。修好后重写本章即可补上。`
          : `⚠ 第${chapterNumber}章的回灌中途失败，已把 ${done} 全部回滚到写前状态（旧账未丢）。`
            + `本章正文已经写入，但账仍是写前那一版；失败原因：${reason}。修好后重写本章即可补上。`
        if (committed.length) reflowFailureNote += `\n本次已提交后又回滚的账目：${committed.join('、')}。`
      }
    }

    /* 到期伏笔的确定性回收：模型写正文时常常忘了在结算表里点"回收"，
       到期伏笔于是永远停在 [ ]，下次写章又把它塞回"本章该收"清单。
       这里补一条不靠模型自述的兜底：到期 + 正文命中核心词 → 标回收（幂等）。 */
    let autoRecycledForeshadows: string[] = []
    try {
      autoRecycledForeshadows = autoRecycleDue(chapterNumber, text)
      if (autoRecycledForeshadows.length) reflowed.foreshadows += autoRecycledForeshadows.length
    } catch (e) {
      console.warn('[novel_write_chapter] 到期伏笔自动回收失败（不影响写章）:', e)
    }

    // 重写旧章的下游提示（助手提的第三个洞，已核实属实）
    //
    //   重写第 N 章之后，第 N+1 章以后的内容可能全是按旧版写的：
    //   下游摘要、人物状态、伏笔回收点都可能对不上。
    //   工具**不应该**自动去改它们（那是创作决定，不是数据清理），
    //   但必须把这件事显式说出来——否则人以为改完一章就完了。
    const rewriteNote = (() => {
      if (!isRewrite) return ''
      try {
        const all = readTimeline()
        const maxReflowed = all
          .filter((e) => e.type === 'reflow' && Number(e.chapter) !== Number(chapterNumber))
          .reduce((m, e) => Math.max(m, Number(e.chapter) || 0), 0)
        const downstream = all
          .filter((e) => Number(e.chapter) > Number(chapterNumber) && e.type !== 'reflow')
          .length
        if (maxReflowed > Number(chapterNumber)) {
          return (
            `⚠ 这是重写第${chapterNumber}章，而后续已写到第${maxReflowed}章（本章之后有 ${downstream} 条状态记录）。` +
            `已经做了：清掉本章旧的时间线条目、重新回灌；跳过人物库「当前状态」覆盖（保住最新状态）。` +
            `还没做：第${Number(chapterNumber) + 1}-${maxReflowed}章的摘要/伏笔回收点/人物状态可能仍按旧版写的——` +
            `要不要过一遍是创作决定，工具不会替你改。`
          )
        }
        return `⚠ 这是重写第${chapterNumber}章（本章是最新章，无下游影响）。`
      } catch {
        return `⚠ 这是重写第${chapterNumber}章。`
      }
    })()

    // 写完章，静默重算「我们基线」
    //
    // 【为什么要有这一步】
    //   `baselines/我们基线.json` 是 **Rolling baseline**——这本书还在写，
    //   每写完一章，"我们现在的文风指标"就变了。
    //   不重算的话，下次 novel_pacing 报的"我们 vs 爆款"比的是**旧数据**，
    //   而且因为基线里带 corpusHash，一跑 --check 就会报"语料变过"——
    //   等于每次体检都要先手动跑一遍生成器。
    //
    // 【为什么不 spawn 子进程】
    //   这条链路踩过太多坑（工作目录、编码、引号转义、路径带空格）。
    //   所以构建逻辑搬进了 novel-metrics.js 的 buildBaseline()，这里直接 require 调。
    //
    // 【为什么绝不让它影响写章】
    //   写完章是主任务，重算是附带。所以：
    //     · refreshOurBaseline() 内部吞掉所有异常，只返回 {ok, ms, error}
    //     · 失败也只是在返回 JSON 里留一行提示，不 throw
    //     · 实测耗时 ~55ms（一次写章几十秒，无感）
    //
    // 【为什么放在这里而不是 saveChapter 之后立刻】
    //   因为后面还有摘要 upsert、条目清理、回灌等步骤；
    //   全都完成后的文件状态才是"这一章的最终状态"。
    //   在更早的位置重算，会算进一个中间态。
    let baselineRefresh = null
    try {
      /* 这个文件是 ESM（顶部是 import），所以 `require` 只有 wuqiao/Bun 那类
       * 混合运行时才有。纯 Node ESM 下会直接 ReferenceError →
       * 写章返回里就多一条「未刷新（require is not defined）」的假失败。
       * 用动态 import 两种运行时就都能跑（novel-metrics.js 是 CJS，inport 得到 default）。 */
      const mod = await import('./novel-metrics.js')
      const metricsMod = (mod as { refreshOurBaseline?: unknown; default?: unknown }).refreshOurBaseline
        ? mod
        : (mod as { default: unknown }).default
      // 传本项目的目录：不传它就退回 WUQIAO_OUR_DIR（那个变量全仓库从没被设置过）
      baselineRefresh = (metricsMod as { refreshOurBaseline: (d: string) => unknown }).refreshOurBaseline(projectDir())
    } catch (e) {
      baselineRefresh = { ok: false, ms: 0, error: (e as Error).message || String(e) }
    }

    return JSON.stringify({
      章节号: chapterNumber,
      // 本章标题（从细纲提取——细纲"第X章 《章名》"自带标题；正文文件不含标题，导出/发布时用）
      //   取 chapterPlan 而不是 planNote：接管模式下 planNote 是空串（不再拼 prompt），
      //     用 planNote 会让每章标题都变成空。
      本章标题: chapterPlan ? (chapterPlan.match(/《(.+?)》/) || [])[1] || '' : '',
      字数: text.length,
      开头: text.slice(0, 120),
      保存路径: chapterWriteFile(chapterNumber).name,
      自动回灌: `角色${reflowed.characters}条/世界观${reflowed.world}条/伏笔${reflowed.foreshadows}条/时间线${reflowed.timeline}条`,
      到期伏笔自动回收: autoRecycledForeshadows.length ? autoRecycledForeshadows.join('、') : '',
      /* 这一栏记的是「本书自己最近长什么样」，**不是达标情况**。
       *   本书大概率是 AI 稿，AI 稿的均值不能当标准（作者已明确否定）。
       *   标准在 `baselines/文风基线.json`（热门真人小说）。 */
      本书现状_非基准: baselineRefresh && baselineRefresh.ok
        ? `${baselineRefresh.chapters} 章 · ${baselineRefresh.ms}ms（只用来跟自己比漂移）`
        : `未刷新（${baselineRefresh ? baselineRefresh.error : '未知'}）——不影响本章`,
      // 修（助手体检发现）：注入警告原来只 console.warn，**不在返回 JSON 里**。
      //   而接管模式下助手只看返回值 → 它永远不知道「这一章的输入是残缺的」。
      //   跟 P0-1 是同一种病：信息在，但到不了使用方。
      细纲对账: (() => {
        const items = thickness.items
        if (!items.length) return '细纲里没有可核对的具体物（金额/日期/时间/数量）——这一章靠模型自己编'
        /* 对账要容忍写法差异：细纲写「上午九点」，正文写成「明天九点」也算用上了。
         *   所以剥掉时间前缀再比核心部分。 */
        const strip = (x: string) => x.replace(/^(?:上午|下午|今天|明天|后天|昨天|凌晨|清晨|傍晚)/, '')
        const hitOf = (x: string) => {
          const k = strip(x)
          return text.includes(x) || (k.length >= 2 && text.includes(k))
        }
        const used = items.filter(hitOf)
        const miss = items.filter((x) => !hitOf(x))
        return used.length + '/' + items.length + ' 个用上了' + (miss.length ? '；没用上：' + miss.join('、') : '')
      })(),
      注入警告: [...injectWarnings, ...(revisedTask ? [`细纲里的本章要求已按对账改过：${revisedTask.task}（原要求与前面重复）`] : []), ...(retracted ? [`重写本章：撤掉旧账 ${retracted} 条（时间线/摘要），随后用 novel_update_state 重新记`] : []), ...nameIssues, ...(quota.note ? [quota.note] : []), ...redline.problems, ...consistency.problems, ...consistency.soft],
    连贯体检: consistency.checked.dead || consistency.checked.speaker
      ? (consistency.problems.length || consistency.soft.length ? [...consistency.problems, ...consistency.soft] : '✓ 没有已死角色复现、没有陌生说话人')
      : `没查全：${consistency.notes.join('；')}`,
      红线: redline.checked
        ? (redline.pass ? '✓ 细纲红线（禁用词 / 允许的数字）全过' : redline.problems)
        : '细纲没写「禁用词」或「唯一数字」——这一章的红线没有机器能验的部分',
      ...(quota.target != null
        ? { 字数明细: { 目标: quota.target, 实际汉字: quota.actual, 差: quota.gap } }
        : {}),
      ...(isTakeover ? { 原稿字数: takeoverSource, 意图: intent } : {}),
      落盘后禁止: '本章已写入 章节内容/第N章.md。不要再拿 read/edit/write 去改它——'
        + '那样摘要、回灌、体检、备份都不会跟着更新。要改就再用 novel_write_chapter 重写这一章。',
      // 新增：结算表缺 confidence 时不静默（助手体检发现 P0——缺了会全被丢弃且无提示）
      结算表提醒:
        settlement && settlement._defaultedConfidence
          ? `⚠ 结算表里有 ${settlement._defaultedConfidence} 条没写 confidence，已按 0.9 处理（默认信任你写的结算表）。`
          : '',
      重写提示: rewriteNote,
      回灌状态: reflowFailureNote || '完成',
      待确认变更: pendingConfirm,
      ...(pendingRepeatNote ? { 待确认变更上次已报: pendingRepeatNote } : {}),
      ...(pendingFilePath && pendingConfirm.length ? { 待确认账本: pendingFilePath } : {}),
      // 三章一轮（500+章实战框架核心制度：每 3 章停一次自检——不攒到 50 章一起修）
      // 新增句式指纹巡检：禁词表杀旧模板，新模板（如"名词短语连发""三拍反常揭示"）要有人盯出生
      // 一章一停：这条不是提醒，是下一步指令——工具返回是模型看得到的最后一段话
      下一步: `第${chapterNumber}章写完了，停在这里。把结果交给作家过目，不要接着写第${chapterNumber + 1}章——`
        + `连写是另一件事：作家明确说「连写/挂机」时才用 novel_batch_write，章数由他定。`,
      三章一轮: chapterNumber > 0 && chapterNumber % 3 === 0
        ? `已完成 ${chapterNumber} 章——建议先回看最近 3 章（重复模式/爽点密度/配角存在感/章末钩子是否雷同/有没有可以用上的素材库细节/高频句式骨架是否在复现——比如连续多章出现同款"名词短语连发"或三段式反常揭示，超了就换写法），再继续写。`
        : '',
      // 落盘前规则扫描结果（advisory，不阻断）：有警告时助手应定点修正并重新提交 text
      文风扫描: lint.pass ? '通过' : lint.warnings,
      // 文风体检（以前只写文件，助手永远看不到）。**只报事实，不下判决**：
      //   作者口径是"比例不是判据"，所以这里给数字和具体句子，不说"像不像人写的"。
      //   改：以前 pass 时只回一个「无越界项」，计数全丢——
      //     于是作者写完一章看不到"这章对话几句"，也就永远不知道差在哪。
      //     现在三项计数恒定回，只有 problems 是"判定"（且已按站得住的判定收窄过）。
      文风体检: {
        // 这一项是整条链路上**偏得最狠**的：真人爆款 30%，AI 稿常见 7%。
        //   数字写在这里当对照，不当阈值——novel_pacing 那边的闸门是基线派生，不读这句话。
        对话句占比: `${styleCheck.dialoguePct}%（同口径真人实测 14%；另有「引号内汉字占全篇」口径是 30%，两套别混着比）`,
        动作密度: styleCheck.motionDensity,
        自由间接占比: `${styleCheck.freeIndirectPct}%`,
        具体问题: (styleCheck.problems && styleCheck.problems.length) ? styleCheck.problems : '无',
        说明: '这些是计数事实，不是判决——要不要改由作家定',
      },
      // 「存在型」扫描（该有的有没有）——以前只写进 .lint-第N章.json 文件，
      //   助手不读那个文件就看不到。现在直接放进返回值，它调完就知道。
      //   判据是「该有的没有」（不是"有没有毛病"）：动作后有反应吗、对白有停顿吗、有没有闲笔。
      存在型扫描: voice.watch.length ? voice.watch : '（没有需要留意的）',
      扫描详情: voice.watch.length || !voice.pass ? `章节内容/.lint-第${chapterNumber}章.json` : '（无）',
      创作罗盘: authorIntentCreated ? '本书首次生成创作罗盘模板（小说资料/author_intent.md）——请作家填写全书承诺/核心卖点/必须保留的设定，写章会更稳' : (authorIntent ? '已注入' : ''),
    }, null, 2)
  },
})

/** 占位符/未完稿标记检测（webnovel-writer placeholder-scan 同款——保存前防"假章节"落盘）
 *  命中模式：中文括号内含 省略/略写/待补/待写 等未完稿标记；或英文 TODO/TBD/FIXME/WIP
 *  不误报：正常省略号"……"、括号内普通内容 */
// 补最常见的未完稿标记：原来只认「未写完」，不认「未完待续 / 待续 /
//   下章继续 / 未完 / 未完待更」——而这恰恰是模型偷懒时的原话，直接过检落盘，
//   于是用户拿到的是一章写了一半的东西，还以为写完了。
const PLACEHOLDER_RE = /[（【][^）】]*(省略|略写|略去|略过|待补|待写|待完善|未写完|未完待续|未完待更|未完|待续|下章继续|内容略|此处略|略(?=[）】]))[^）】]*[）】]|\b(TODO|TBD|FIXME|WIP)\b/i
function detectPlaceholders(text: string): string[] {
  const found: string[] = []
  const re = new RegExp(PLACEHOLDER_RE.source, 'gi')
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    found.push(m[0].trim().slice(0, 40))
    if (found.length >= 10) break
  }
  return found
}

/** 生成章节摘要（质量强化：200字固定结构，喂全文首尾——开头设定/伏笔不被忽略；旧版80-120字只读尾部2500字） */
async function summarizeChapter(text: string): Promise<string> {
  try {
    // 首尾兼顾：关键事件/新设定通常在开头展开、钩子在结尾；中间段对摘要价值低
    const head = text.slice(0, 1500)
    const tail = text.slice(-1500)
    const result = await deepseek({
      system: '你是小说编辑，输出章节摘要。',
      purpose: 'summary',
      prompt: `给下面的章节写摘要（200字左右，严格按固定结构）：

【结构要求】
- 关键事件：本章发生了什么（2-3条，具体到人物做了什么）
- 新信息：新设定/新角色/新地点（如有）
- 伏笔：本章埋了什么伏笔（如有，写清内容）
- 章末钩子：结尾留了什么悬念（一句话）

【正文开头】${head}

【正文结尾】${tail}`,
      temperature: 0.3,
      maxTokens: 400,
    })
    const s = result.trim().replace(/\n+/g, '\n')
    if (s.length > 20) return s
  } catch { /* 摘要失败不阻塞 */ }
  return `${text.slice(0, 60).replace(/\n/g, ' ')}…（本章${text.length}字）`
}

/** 提取章节状态（P0.2 自动回灌——结构化输出带置信度 0-1；≥0.8 自动写回，0.5-0.8 待确认） */
async function extractChapterState(chapterText: string, currentArchive: string, chapterNumber: number): Promise<{
  characters: Array<{ name: string; change: string; info?: string; confidence: number }>
  newCharacters: Array<{ name: string; info: string; confidence: number }>
  world: Array<{ type: string; content: string; confidence: number }>
  foreshadows: Array<{ name: string; content: string; recycleChapter?: number; confidence: number }>
  timeline: Array<{ event: string }>
}> {
  const result = await deepseek({
    system: '你是小说编辑，负责维护小说状态档案。只输出 JSON，不要多余文字。',
    purpose: 'summary',
    prompt: `根据第${chapterNumber}章正文，提取状态变化（每项带置信度 confidence 0-1：明确写出≥0.8，合理推断 0.5-0.8，猜测<0.5）：
1. characters：已有角色的状态变化（境界/实力/位置/关系/处境/情绪，25字内）
2. newCharacters：本章新登场的角色（30字内定位）
3. world：世界观增量（新地点/势力/规则揭示，20字内）
4. foreshadows：本章新埋的伏笔（recycleChapter 为预计回收章，未知填 0）
5. timeline：本章关键事件（1-3条纯事实，20字内）

输出 JSON：
{"characters":[{"name":"","change":"","confidence":0}],"newCharacters":[{"name":"","info":"","confidence":0}],"world":[{"type":"new_location|faction|rule|info","content":"","confidence":0}],"foreshadows":[{"name":"","content":"","recycleChapter":0,"confidence":0}],"timeline":[{"event":""}]}
没有就输出空数组。

【本章正文】
${chapterText.length > 4000
  ? `${chapterText.slice(0, 4000)}\n\n……（中段略，以下为本章结尾）……\n\n${chapterText.slice(-2000)}`
  : chapterText}

【现有人物名录（判断是否新角色/已有角色——这一步只需要知道"见过没有"，所以只给名字不给完整设定）】
${(() => {
  // 修：原来是 currentArchive.slice(0, 1500)。
  //   人物库有 3197 字符 / 10 个角色，截到 1500 会漏掉后 5 个 ——
  //   于是「周慎行/曹姐/小北/丙字十七号/朱笔先生/周鸣」可能被判成新角色。
  //   这一步只需要判断「有没有见过这个名字」，给全量名录就够。
  const heads = String(currentArchive || '').match(/^##\s+(.+)$/gm) || []
  const names = heads.map((s) => s.replace(/^##\s+/, '').trim()).filter(Boolean)
  return names.length ? names.join(' / ') : String(currentArchive || '').slice(0, 1500)
})()}`,
    temperature: 0.3,
    maxTokens: 1200,
  })
  const json = result.trim().replace(/```json\n?/g, '').replace(/```/g, '').trim()
  const parsed = JSON.parse(json)
  return {
    characters: parsed.characters || [],
    newCharacters: parsed.newCharacters || [],
    world: parsed.world || [],
    foreshadows: parsed.foreshadows || [],
    timeline: parsed.timeline || [],
  }
}

/** 结算表结构（与 extractChapterState 返回一致——可无缝复用回灌逻辑；recycledForeshadows 为 伏笔回收声明） */
interface SettlementState {
  characters: Array<{ name: string; change: string; info?: string; confidence: number }>
  newCharacters: Array<{ name: string; info: string; confidence: number }>
  world: Array<{ type: string; content: string; confidence: number }>
  foreshadows: Array<{ name: string; content: string; recycleChapter?: number; confidence: number }>
  recycledForeshadows?: Array<{ name: string }>
  // 新增：谁在这一章新知道了什么。可选——老结算表没有这一栏照样能解析。
  knowledge?: Array<{ name: string; knows: string; confidence: number }>
  timeline: Array<{ event: string }>
  // 新增：解析时补了几条缺失的 confidence（0 = 结算表写全了）
  //   补的值是 0.9（默认信任会话模型手写的结算表），但要在返回里说出来，不静默。
  _defaultedConfidence?: number
}

/** 解析结算表 JSON（容错：可能被代码块包裹/带说明文字——取首个 { 到末个 }；解析失败返回 null——调用方回退旧提取） */
function tryParseSettlement(raw: string): SettlementState | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1))
    if (!parsed || typeof parsed !== 'object') return null
    if (!Array.isArray(parsed.characters) && !Array.isArray(parsed.newCharacters) &&
        !Array.isArray(parsed.world) && !Array.isArray(parsed.foreshadows) && !Array.isArray(parsed.timeline)) return null
    // 修 P0 级 bug（助手体检发现）：
    //
    //   原来：直接 `Array.isArray(parsed.characters) ? parsed.characters : []`，
    //   **不给条目的 confidence 兜底**。
    //   而下游全是 `x.confidence >= 0.8` / `>= 0.5` 判断 ——
    //   `undefined >= 0.8` 和 `undefined >= 0.5` **都是 false**。
    //
    //   后果：结算表漏写 confidence → 一条都不写回，连「待确认变更」都不进，
    //        只回一句「角色0条/世界观0条/伏笔0条」。**静默丢弃。**
    //   实测（助手）：同一份内容，带 confidence → 角色1/世界观1/伏笔1/时间线3；
    //        不带 → 全 0，**无任何提示**。
    //
    //   修法：缺 confidence 时兜底成 **0.9**（结算表是会话模型自己写的，
    //        它写得出来就说明它认为是对的——该默认信任，而不是默认丢弃）。
    //        但**不能静默**：统计补了几条，塞进 `_defaultedConfidence`，
    //        由调用方在返回 JSON 里说明。
    let defaulted = 0
    const withConf = (arr: any[]): any[] =>
      (Array.isArray(arr) ? arr : []).map((x) => {
        if (!x || typeof x !== 'object') return x
        if (typeof x.confidence !== 'number' || Number.isNaN(x.confidence)) {
          defaulted++
          return { ...x, confidence: 0.9 }
        }
        return x
      })
    return {
      characters: withConf(parsed.characters),
      newCharacters: withConf(parsed.newCharacters),
      world: withConf(parsed.world),
      foreshadows: withConf(parsed.foreshadows),
      recycledForeshadows: Array.isArray(parsed.recycledForeshadows) ? parsed.recycledForeshadows : [],
      // ：knowledge 可选。老结算表没有这一栏 → 空数组，不影响其他字段。
      knowledge: withConf(parsed.knowledge),
      timeline: Array.isArray(parsed.timeline) ? parsed.timeline : [],
      // ：补了几条 confidence（0 = 结算表写全了；>0 时返回里会提示）
      _defaultedConfidence: defaulted,
    }
  } catch { return null }
}
