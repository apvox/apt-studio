// novel-metrics.js —— 文风指标的**唯一真源**
//
// 为什么要有这个文件
//
// 起因：`novel_pacing.ts` 里那六项爆款基线（24.4 / 35.3 / 7.8 / 1.4 / 29.7 / 7.4）
// 是 谁算的、用什么脚本算的——**没人记得，也没留记录**。
// 我用两种算法复现，都复现不出来（差最多的一项是短句占比，差 6.4 个点）。
// 而且同一个「对话占比」在仓库里有四个数：29.7（常量）/ 29.3（硬编码文案）/
// 30.3（当前算法重算）/ 28.7（我的文风指纹.py）。
//
// 后果不是数字难看，是：**它每次说「你句子偏短、对话偏少」，依据都不可查。**
//
// 所以按 Reproducible Analytical Pipeline（RAP）的原则重做：
//    ① 指标怎么算，只有这一处定义（本文件）
//    ② 基线由本文件从语料算出来，落 JSON，带元数据和 corpusHash
//    ③ 消费方（novel_pacing）读 JSON，不再硬编码
//    ④ 语料一改 hash 就变 → 提示该重算（drift 检测的钩子）
//
// 口径严格对齐 `novel_pacing.ts`（因为它是主要消费方，改了它会改变所有判断）：
//    · 分句   ：novel-core 的 splitSentences（依据 W3C clreq：。！？… 断句，；不断）
//    · 句子过滤：trim 后**字符长度 < 4 的丢弃** ← 这一条是两套算法分叉的根源
//                （不过滤的话，单字碎片会被算成"句子"，短句占比虚高 12 个点）
//    · 汉字计数：cnLen（只数 [\u4e00-\u9fa5]）
//    · 段落   ：trim 后 length >= 4 且汉字数 > 0
//    · 对话   ：novel-core 的 extractQuotedSpans（两种引号都认）
//    · 动作词 ：下面 ACTION_RE 那张表
//
// 两类基线的性质不同，别混（drift 基线理论）：
//    爆款 51 章 = Curated evaluation dataset（固定评估集，不会变）
//    我们的书   = Rolling baseline（还在写，每次重算）
//   本文件只负责算；"该不该重算"由 corpusHash 判断。

'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const core = require('./novel-core.js')

// ── 算法版本 ────────────────────────────────────────────────────────────
// 改任何指标定义都要 +1，并在这里写清改了什么（基线 JSON 里会存这个号）。
//
// @1  最初（只有六项，口径对齐 novel_pacing）
// @2  修：baselinePath() 从 .ts 挪到本文件（import.meta 在 CJS 下不可用）
// @3  扩：新增 mtld / ttrRaw / 五项感官 / explicitSimilePerK
//     （从 文风指纹.py 搬进来；「比喻密度」改名为「明喻标记」，因为正则测不到隐喻）
//     这一版新增的项**不影响**原有六项的计算，但 JSON 的结构变了，
//       所以旧基线必须重生成——版本号就是用来提醒这件事的。
const ALGORITHM_VERSION = 3

// ── 动作词表 ────────────────────────────────────────────────────────────
// 跟 novel_pacing.ts 原来那张表**完全一致**。
//   扩大词表会改变「动作词/千字」这个指标的历史可比性，属于破坏性变更。
const ACTION_RE = /[拿推拉抓握捏按踩踢转走跑冲撞扔摔拍敲摘拔插塞扯拽]/g

// ── 汉字计数 ────────────────────────────────────────────────────────────
const HAN_RE = /[\u4e00-\u9fa5]/g

function cnLen(s) {
  const m = s.match(HAN_RE)
  return m ? m.length : 0
}

// ══════════════════════════════════════════════════════════════════════════
// 词汇丰富度：MTLD（新增）
// ══════════════════════════════════════════════════════════════════════════
//
// 为什么不用裸 TTR
//   "the simple type-token ratio **falls mechanically as documents grow longer**,
//    MTLD uses sequential factor-reset points to produce scores directly comparable
//    across texts" —— MTLD 是标准的长度稳健词汇丰富度度量（MetricGate / Emergent Mind 综述）
//
//   实测过这个坑：51 章合并算 TTR 和逐章算再平均，结果差好几个点。
//   那不是"哪本书词汇更丰富"，是**长度伪影**——文本越长，重复越多，TTR 自然越低。
//   → 词表一样的两段文字，一段 1000 字一段 10 万字，裸 TTR 能差一倍。
//
// MTLD 怎么算（Measure of Textual Lexical Diversity）
//   顺序扫 token，实时跟踪当前的 running TTR（types / tokens）。
//   当 TTR 跌破阈值（默认 0.72）→ 记一个"因子"，**重置计数**，继续扫。
//   扫完后，末尾残余部分按 (1 - 当前TTR) / (1 - 阈值) 折算成**部分因子**。
//   MTLD = 总 token 数 / 总因子数。
//
//   直觉：它回答的是"平均要看多少个 token，词汇才会开始明显重复"。
//   数值大 = 用词变化多；数值小 = 翻来覆去那几百个字。
//
// 中文没有分词，token 用什么
//   用**单个汉字**当 token。这是中文 MTLD 最常见的做法（不依赖分词器，
//   也避免"用哪套词典"这种新的口径问题）。
//   代价：会把"的""了""是"这类高频虚词算成重复，所以中文 MTLD 绝对值偏低，
//   **只在同一语言内部横向比，别跟英文的 MTLD 数值对照**。
const MTLD_THRESHOLD = 0.72

/**
 * MTLD：顺序因子重置法。
 * @param {string[]} tokens 已经切好的 token 序列（这里传汉字数组）
 * @param {number} threshold TTR 阈值，默认 0.72
 */
function mtld(tokens, threshold = MTLD_THRESHOLD) {
  if (!tokens.length) return 0

  function countFactors(seq) {
    let factors = 0
    let types = new Set()
    let tokenCount = 0

    for (const t of seq) {
      tokenCount++
      types.add(t)
      const ttr = types.size / tokenCount
      if (ttr <= threshold) {
        factors++
        types = new Set()
        tokenCount = 0
      }
    }

    // 末尾残余：按"离阈值还差多少"折算成部分因子
    if (tokenCount > 0) {
      const ttr = types.size / tokenCount
      const partial = (1 - ttr) / (1 - threshold)
      factors += partial
    }
    return factors || 1
  }

  // 正向 + 反向各算一遍再平均：单向 MTLD 对文本末尾很敏感（残余折算比例大），
  // 双向平均能压掉这个位置偏差。这是 MTLD 实现的常规做法。
  const forward = seq2factors(tokens, threshold)
  const backward = seq2factors([...tokens].reverse(), threshold)
  return (forward + backward) / 2

  function seq2factors(seq, th) {
    let factors = 0
    let types = new Set()
    let tokenCount = 0
    for (const t of seq) {
      tokenCount++
      types.add(t)
      if (types.size / tokenCount <= th) {
        factors++
        types = new Set()
        tokenCount = 0
      }
    }
    if (tokenCount > 0) {
      const ttr = types.size / tokenCount
      factors += (1 - ttr) / (1 - th)
    }
    return tokens.length / (factors || 1)
  }
}

// ══════════════════════════════════════════════════════════════════════════
// 感官分布（从 Python 脚本搬进来）
// ══════════════════════════════════════════════════════════════════════════
//
// 重要声明：这是**用字频率的粗略代理，不是语义分析**。
//
//   中文没有权威的「标准感官词典」。这里的分类依据是语言学里对"基本感觉义"
//   的判定（参见 Zhao 2019《通感、隐喻与认知》：亮→视觉、响→听觉、甜→味觉、
//   臭→嗅觉、软/冷/痛→触觉）。
//
// 已知局限（必须承认，别当精确指标用）：
//   ① **不做词性消歧**：「光」在"光很亮"里是视觉、在"桌面很光"里是触觉，我们一律算视觉。
//   ② **不做通感解析**：「甜」本身是味觉，但"甜言蜜语"是听觉/社会义——我们算味觉。
//   ③ 词表必然**不全**：只覆盖常见字/词，冷僻的感官描写会被漏掉。
//   ④ 因此：**只用来比"趋势"（我们嗅觉是不是长期偏少），不能用来比"绝对水平"。**
// 词表的正则**必须带 g 标志**——不带的话 String.match() 只返回第一个匹配，
//   五个感官维度会全部变成 "1 / 总字数"，看起来像 0.08% 这种常数（踩过这个坑）。
const SENSE_TABLES = {
  visual: /[看瞧望见盯瞟瞥瞅瞪观望]|颜色|光亮|暗|影|白|黑|红|灰/g,
  audio: /[听响]|声音|动静|嗡|哐|咔|嗒|啪|吱|叮|呜/g,
  smell: /[闻嗅]|味道|腥|霉|香|臭|焦/g,
  touch: /[摸碰触]|硬|软|凉|烫|潮|湿|糙|滑|厚|薄|冷|热|黏|扎/g,
  taste: /[尝]|甜|苦|咸|酸|涩|辣|鲜/g,
}

// ══════════════════════════════════════════════════════════════════════════
// 明喻标记密度（从"比喻密度"改名 + 收窄定义）
// ══════════════════════════════════════════════════════════════════════════
//
// 为什么改名：原来叫「比喻密度」，这个名字**是错的**。
//
//   中文隐喻/明喻识别是需要模型的 NLP 任务（见 arxiv 2603.10784 等七套中文隐喻
//   数据集的评框架，以及 ACM 3773989 的多模态隐喻数据集）。
//   用正则数「像/似/仿佛」只能测到**带标记词的明喻**，测不到：
//     · 隐喻（"他是条蛇"）—— 没有标记词
//     · 借喻、转喻 —— 完全测不到
//     · 明喻的标记词也常有误报（"像样""好像""不像话""像话吗"）
//
// 所以这个指标叫 `explicitSimilePerK`（明喻标记/千字），
//   它回答的是"这段话里出现了多少次明喻标记词"，**不是"用了多少比喻"**。
//   想看真比喻数量，得上模型，不是正则能解决的。
const SIMILE_RE = /像|似|仿佛|宛如|犹如|宛若/g
// 误报白名单：命中这些词就从前面的计数里扣掉
const SIMILE_FALSE_POSITIVE_RE = /像样|好像|不像话|像话|画像|遗像|图像|印象|想象|偶像|塑像|像片|像素|肖像|神来之像/g

function countSimiles(body) {
  const all = (body.match(SIMILE_RE) || []).length
  const fp = (body.match(SIMILE_FALSE_POSITIVE_RE) || []).length
  return Math.max(0, all - fp)
}

/**
 * 单章指标。
 *
 * @param {string} body 章节正文（已剥掉标题的话更好，但本函数不负责剥）
 * @returns {object|null} 没有汉字则返回 null
 */
function extractMetrics(body) {
  const chars = cnLen(body)
  if (!chars) return null

  // ① 分句 + 过滤（字符长度 < 4 丢弃，这是跟旧 Python 脚本的关键差别）
  const rawSents = core.splitSentences(body)
  const lens = []
  for (const raw of rawSents) {
    const tr = raw.trim()
    if (tr.length < 4) continue
    const n = cnLen(tr)
    if (n > 0) lens.push(n)
  }

  // ② 段落（非空行，trim 后 length >= 4 且含汉字）
  let paras = 0
  for (const line of body.split('\n')) {
    const t = line.trim()
    if (t.length >= 4 && cnLen(t) > 0) paras++
  }

  // ③ 对话（引号内汉字 / 总汉字）
  let dialogHan = 0
  for (const span of core.extractQuotedSpans(body)) {
    dialogHan += cnLen(span.text)
  }

  // ④ 动作词
  const actMatch = body.match(ACTION_RE)
  const actions = actMatch ? actMatch.length : 0

  // ⑤ 句子长度分布
  let sumLen = 0
  let shortCnt = 0
  let longCnt = 0
  for (const n of lens) {
    sumLen += n
    if (n <= 15) shortCnt++
    if (n >= 50) longCnt++
  }

  const sentCount = lens.length || 1

  // ── 词汇丰富度 ──────────────────────────────────────────────────────
  const hanChars = body.match(HAN_RE) || []
  const ttrRaw = hanChars.length ? (new Set(hanChars).size / hanChars.length) * 100 : 0
  const mtldScore = mtld(hanChars)

  // ── 感官分布（用字频率代理，不是语义分析）────────────────────────────
  const sensory = {}
  for (const [key, re] of Object.entries(SENSE_TABLES)) {
    const hits = (body.match(re) || []).length
    sensory[key] = (hits / chars) * 100
  }

  // ── 明喻标记（不是"比喻数量"）─────────────────────────────────────────
  const explicitSimilePerK = (countSimiles(body) / chars) * 1000

  return {
    chars,
    sentCount: lens.length,
    paraCount: paras,
    avgSent: lens.length ? sumLen / lens.length : 0,
    shortPct: (shortCnt / sentCount) * 100,
    longPct: (longCnt / sentCount) * 100,
    sentPerPara: paras ? lens.length / paras : 0,
    dialogPct: (dialogHan / chars) * 100,
    actionPerK: (actions / chars) * 1000,
    // 新增
    mtld: mtldScore,
    ttrRaw,
    sensoryVisual: sensory.visual,
    sensoryAudio: sensory.audio,
    sensorySmell: sensory.smell,
    sensoryTouch: sensory.touch,
    sensoryTaste: sensory.taste,
    explicitSimilePerK,
  }
}

/**
 * 多章加权汇总（按汉字数加权，不是简单平均——短章不该跟长章同权）。
 */
function aggregateMetrics(rows) {
  const valid = rows.filter(Boolean)
  if (!valid.length) return null
  const totalHan = valid.reduce((a, r) => a + r.chars, 0)
  if (!totalHan) return null

  const w = (key) => valid.reduce((a, r) => a + r[key] * r.chars, 0) / totalHan

  return {
    chars: totalHan,
    chapters: valid.length,
    sentCount: valid.reduce((a, r) => a + r.sentCount, 0),
    avgSent: w('avgSent'),
    shortPct: w('shortPct'),
    longPct: w('longPct'),
    sentPerPara: w('sentPerPara'),
    dialogPct: w('dialogPct'),
    actionPerK: w('actionPerK'),
    // 新增的八项
    //   注意 MTLD 的汇总方式：它本来就长度稳健，但还是按字数加权——
    //     这跟"合并全文算一次 MTLD"不同（后者会把 150 章当一段连续文本，
    //     跨章重复会被算成"词汇重复"，不公平）。加权平均各章 MTLD 更合理。
    mtld: w('mtld'),
    ttrRaw: w('ttrRaw'),
    sensoryVisual: w('sensoryVisual'),
    sensoryAudio: w('sensoryAudio'),
    sensorySmell: w('sensorySmell'),
    sensoryTouch: w('sensoryTouch'),
    sensoryTaste: w('sensoryTaste'),
    explicitSimilePerK: w('explicitSimilePerK'),
  }
}

// ── 语料 hash（drift 检测用）────────────────────────────────────────────
//   把所有文件的**路径 + 大小 + 内容**一起 hash。
//   语料一改，hash 变 → 基线该重算。这是唯一能发现"基线过期"的机制。
function hashCorpus(files) {
  const h = crypto.createHash('md5')
  const sorted = [...files].sort()
  for (const f of sorted) {
    h.update(path.basename(f))
    h.update(String(fs.statSync(f).size))
    h.update(fs.readFileSync(f))
  }
  return h.digest('hex')
}

/** 递归收集目录下所有 .md（按扩展名，不按名字猜） */
function collectMarkdown(dir) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectMarkdown(p))
    else if (entry.name.endsWith('.md')) out.push(p)
  }
  return out.sort()
}

const METRIC_KEYS = [
  'avgSent',
  'shortPct',
  'longPct',
  'sentPerPara',
  'dialogPct',
  'actionPerK',
  // 新增（从文风指纹.py 搬进来 + 改名）
  'mtld',
  'ttrRaw',
  'sensoryVisual',
  'sensoryAudio',
  'sensorySmell',
  'sensoryTouch',
  'sensoryTaste',
  'explicitSimilePerK',
]

const METRIC_LABELS = {
  avgSent: '平均句长',
  shortPct: '短句占比(≤15)',
  longPct: '长句占比(≥50)',
  sentPerPara: '每段句数',
  dialogPct: '对话占比',
  actionPerK: '动作词/千字',
  mtld: '词汇丰富度MTLD',
  ttrRaw: '裸TTR(仅同长比)',
  sensoryVisual: '视觉词%',
  sensoryAudio: '听觉词%',
  sensorySmell: '嗅觉词%',
  sensoryTouch: '触觉词%',
  sensoryTaste: '味觉词%',
  explicitSimilePerK: '明喻标记/千字',
}

// ── 基线文件路径 ────────────────────────────────────────────────────────
//
// 为什么路径放在这个文件里，而不是在 novel_pacing.ts 里算：
//   novel_pacing.ts 里我本来写了 `new URL(import.meta.url).pathname...`，
//   但 `~/.config/wuqiao/package.json` 没设 `type`（默认 CommonJS），
//   而 `import.meta` 在 CJS 下**不可用** —— 会直接抛错。
//   本文件是纯 CJS（module.exports + __dirname），所以把路径解析放这里最稳：
//   调用方只管 `require('./novel-metrics.js').baselinePath()`。
const BASELINE_DIR = path.join(__dirname, 'baselines')

/** 基线 JSON 的绝对路径 */
function baselinePath(which) {
  return path.join(BASELINE_DIR, which === 'our' ? '我们基线.json' : '文风基线.json')
}

// ── 语料目录（默认值，调用方可覆盖）───────────────────────────────────
// 爆款语料**不再随仓库/安装包分发**：原来 tools/corpus/ 里是 51 篇
//   热门小说的正文切片，跟着 git 和 407MB 安装包一起走——那是别人的版权内容。
//   功能不砍，改成读用户自己准备的目录，解析顺序：
//     ① 本目录自带 corpus/（只有开发机还有，用来继续跑本地基线）
//     ② 环境变量 WUQIAO_CORPUS_DIR
//     ③ 用户文档目录 Documents/WuQiao/corpus（应用的用户数据目录）
//   都没有就返回第三个候选，让报错信息直接告诉用户"该把语料放哪"。
function resolveCorpusDir() {
  const userCorpus = path.join(
    process.env.USERPROFILE || process.env.HOME || '',
    'Documents',
    'WuQiao',
    'corpus',
  )
  const candidates = [process.env.WUQIAO_CORPUS_DIR, path.join(__dirname, 'corpus'), userCorpus]
    .filter(Boolean)
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  return userCorpus
}
const DEFAULT_CORPUS_DIR = resolveCorpusDir()
// 「我们自己的书」目录：**不写死**——每台机器不一样。
// 优先读环境变量 WUQIAO_OUR_DIR；没设就必须由调用方传 dir。
const DEFAULT_OUR_DIR = process.env.WUQIAO_OUR_DIR || ''

// ══════════════════════════════════════════════════════════════════════════
// 基线构建（从 生成文风基线.cjs 挪进来）
// ══════════════════════════════════════════════════════════════════════════
//
// 为什么要挪
//   需求是"写完章自动更新我们基线"。如果写章工具去 spawn 一个子进程跑 .cjs，
//   会有工作目录、编码、引号一堆坑（这套环境踩过很多次）。
//   把构建逻辑放进真源，调用方 `require` 之后直接调函数，没有子进程。
//
// 为什么构建逻辑放这里而不是放写章工具里
//   构建要用 extractMetrics/aggregateMetrics/hashCorpus —— 那些就在本文件。
//   放在别处等于又把"算法"和"调用者"耦合回去。
//
// 写盘是调用方的责任吗
//   不是。这个函数自己写盘。因为"基线"的定义就包含"落在哪"，
//   让调用方决定路径只会多一个出错点。
//
// @param {object} opts
//   opts.which   'corpus' | 'our'（决定默认语料目录、输出文件名、kind）
//   opts.dir     覆盖语料目录
// @returns {object} 构建结果（成功时带 outPath；失败时带 error，**不抛异常**）
function buildBaseline(opts = {}) {
  const fs = require('node:fs')
  const which = opts.which === 'our' ? 'our' : 'corpus'
  const isOur = which === 'our'
  const rootDir = opts.dir || (isOur ? DEFAULT_OUR_DIR : DEFAULT_CORPUS_DIR)

  if (!rootDir) {
    return {
      error: isOur
        ? '没指定「我们自己的书」目录 —— 算我们基线要传 dir，或设环境变量 WUQIAO_OUR_DIR'
        : '爆款语料目录未配置',
    }
  }
  if (!fs.existsSync(rootDir)) {
    return {
      error:
        (isOur ? '我们的' : '爆款') +
        '语料目录不存在: ' + rootDir +
        '（把你的 .md 放进去，或设 WUQIAO_CORPUS_DIR 指到别的目录）',
    }
  }

  let files = collectMarkdown(rootDir)
  if (isOur) {
    // 我们的正文目录里可能混着备份/示范稿，只认 第N章.md
    files = files.filter((f) => /^第\d+章\.md$/.test(path.basename(f)))
  }
  if (!files.length) {
    return { error: (isOur ? '我们的' : '爆款') + '语料目录里没有可用 .md: ' + rootDir }
  }

  const books = new Map()
  const rows = []
  for (const f of files) {
    const body = fs.readFileSync(f, 'utf-8')
    const r = extractMetrics(body)
    if (!r) continue
    rows.push(r)
    let b
    if (isOur) b = path.basename(rootDir) || '本书'
    else {
      const rel = path.relative(rootDir, f)
      const parts = rel.split(path.sep)
      b = parts.length > 1 ? parts[0] : path.basename(f).replace(/_\d+\.md$/, '')
    }
    if (!books.has(b)) books.set(b, { files: 0, han: 0 })
    const acc = books.get(b)
    acc.files++
    acc.han += r.chars
  }

  const agg = aggregateMetrics(rows)
  if (!agg) return { error: '汇总失败（没有可用汉字）' }

  const m = {}
  for (const k of METRIC_KEYS) m[k] = Number(agg[k].toFixed(2))

  const built = {
    generatedAt: new Date().toISOString(),
    kind: isOur ? 'rolling' : 'curated',
    /* 这份 rolling 基线**不是目标值，也不许用来标定任何阈值**。
     *   它记录的是"这本书自己最近长什么样"——而这本很可能是 AI 写的。
     *   拿 AI 稿的数字当写作标准没有意义；标准只能来自热门真人小说（curated 那份）。
     *   唯一合法用途：看自己的写法有没有突然变样（和同期的自己比）。 */
    kindNote: isOur
      ? '本书现状记录（可能是 AI 稿）：只跟同期的自己比漂移，不是目标值，不参与任何阈值标定'
      : 'Curated evaluation dataset —— 固定的爆款评估集，不会变；除非换语料',
    algorithm: 'novel-metrics.js@' + ALGORITHM_VERSION,
    corpusDir: rootDir,
    corpusHash: hashCorpus(files),
    corpus: [...books.entries()]
      .sort((a, b) => b[1].han - a[1].han)
      .map(([book, v]) => ({ book, files: v.files, han: v.han })),
    total: { files: files.length, chapters: agg.chapters, han: agg.chars, sentences: agg.sentCount },
    metrics: m,
    notes: [
      '口径：分句用 novel-core.splitSentences；trim 后字符长度 <4 的碎片句丢弃；',
      '汉字只数 [\\u4e00-\\u9fa5]；对话用 novel-core.extractQuotedSpans；',
      '汇总按汉字数加权（不是简单平均）。完整定义见 novel-metrics.js 头部注释。',
      '★ 词汇丰富度看 mtld（长度稳健）；ttrRaw 受文本长度影响，仅同长度可比。',
      '★ sensory* 是用字频率的粗略代理，不是语义分析（不做词性消歧/通感识别）。',
      '★ explicitSimilePerK 是「明喻标记词/千字」，不是「比喻数量」——隐喻测不到。',
    ],
  }

  const outPath = baselinePath(which)
  fs.mkdirSync(BASELINE_DIR, { recursive: true })
  fs.writeFileSync(outPath, JSON.stringify(built, null, 2), 'utf-8')
  built.outPath = outPath
  return built
}

/**
 * 静默重算「我们基线」——给 novel_write_chapter 写完章后调用。
 *
 * 设计原则：**绝不让它的失败影响写章**。
 *   写完章是主任务，重算基线是附带。所以：
 *     · 不抛异常
 *     · 失败只返回 {ok:false, error}，调用方记录一下就行
 *     · 耗时实测 ~94ms（一次写章几十秒，可以忽略）
 *
 * @returns {{ok:boolean, ms:number, chapters?:number, error?:string}}
 */
/* 重算「我们这本书」的滚动基线。
 *
 * dir 不传时退回 WUQIAO_OUR_DIR —— 但那个环境变量全仓库从来没被设置过，
 * 于是写章每轮都返回一条「未刷新」的假警告。调用方（novel_write_chapter）
 * 现在把 projectDir() 传进来，这条链才算真的接通。
 */
function refreshOurBaseline(dir) {
  const t0 = Date.now()
  try {
    const r = buildBaseline({ which: 'our', dir: dir || DEFAULT_OUR_DIR })
    if (r.error) return { ok: false, ms: Date.now() - t0, error: r.error }
    return { ok: true, ms: Date.now() - t0, chapters: r.total.chapters, outPath: r.outPath }
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: e && e.message ? e.message : String(e) }
  }
}

/* 对外只留真正被别处用到的。
 *   ALGORITHM_VERSION / hashCorpus / collectMarkdown / BASELINE_DIR / DEFAULT_OUR_DIR
 *   都是内部零件，导出过但全仓无人引用（断链审计查出来的）。 */
module.exports = {
  METRIC_KEYS,
  METRIC_LABELS,
  cnLen,
  extractMetrics,
  aggregateMetrics,
  baselinePath,
  buildBaseline,
  refreshOurBaseline,
  DEFAULT_CORPUS_DIR,
  resolveCorpusDir,
}
