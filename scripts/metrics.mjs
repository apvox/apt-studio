#!/usr/bin/env node
/**
 * 文风量具 —— 拿真数据说话，不靠"感觉像 AI"。
 *
 * 用法：
 *   node scripts/metrics.mjs --drift              检查基线是否过期（corpusHash）
 *   node scripts/metrics.mjs <目录或文件>          量这个目录的破折号/比喻/句长
 *   node scripts/metrics.mjs <目录> --ref <目录>   拿另一组做对照（默认爆款语料）
 *
 * 为什么单独有这个脚本：`novel-metrics.js` 是六个核心指标的**算法真源**，
 * 但"破折号密度"这类 advisory 指标不在那六项里。它进不进指标体系先不拍板，
 * 但**量法必须可复现**——同一个数两个人量出两个样，就是又一次"依据不可查"。
 *
 * 口径（和 novel-metrics.js 对齐）：
 *   · 汉字 = [\u4e00-\u9fa5] 计数
 *   · 句子 = 。！？… 断句（；不断）
 *   · 非法行：markdown 标题、代码块、分隔线不计入
 *   · 破折号 = 连续 —— 算一处（1 处 = 2 个 em dash）
 *   · 比喻标记 = 像/仿佛/如同/似/好像/宛如/犹如（明喻标记，测不到隐喻，所以叫"标记"不叫"比喻"）
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const WUQIAO = path.resolve('resources-extra/config/wuqiao')
const metrics = require(path.join(WUQIAO, 'tools/novel-metrics.js'))
const BASELINE_DIR = path.join(WUQIAO, 'tools/baselines')

const HAN = /[\u4e00-\u9fa5]/g
const SIMILE = /(?:像|仿佛|如同|好像|宛如|犹如|似的)/g

function stripMarkdown(t) {
  return t
    .replace(/```[\s\S]*?```/g, '')
    .replace(/^#{1,6}\s.*$/gm, '')
    .replace(/^[-*_]{3,}\s*$/gm, '')
}

/**
 * 默认跳过"不是正文"的 md：诊断/方案/说明/报告/体检/清单这类。
 * 为什么默认跳：拿一整个工作区量指标，方案文档和人写的正文混在一起，
 * 算出来的对话占比会被评论文体拉平——那等于换了一个算法在量，不是同一个数。
 * 要连这些一起量，加 `--all`。
 */
const REPORT_RE = /(诊断|方案|说明|报告|体检|检查|决策|执行|核实|清单|总表|回顾|交代|证据|研究|对照|笔记|手册|台账|改动|修复|审计|策略|计划|总结|README|说明)/

function collect(dir, includeReports = false) {
  const out = []
  if (!fs.existsSync(dir)) return out
  const st = fs.statSync(dir)
  if (st.isFile()) return [dir]
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...collect(p, includeReports))
    else if (e.name.endsWith('.md') && (includeReports || !REPORT_RE.test(e.name))) out.push(p)
  }
  return out.sort()
}

/** 一套指标（破折号/比喻标记是 advisory，其余走 novel-metrics 的算法） */
function measure(files) {
  let han = 0
  let dash = 0
  let simile = 0
  let sentences = 0
  let dialogChars = 0
  for (const f of files) {
    const raw = fs.readFileSync(f, 'utf8')
    const t = stripMarkdown(raw)
    han += (t.match(HAN) || []).length
    dash += (t.match(/——+/g) || []).length
    simile += (t.match(SIMILE) || []).length
    const sents = metrics.cnLen ? t.split(/[。！？…]+/).map((s) => s.trim()).filter((s) => s.length >= 4) : []
    sentences += sents.length
    for (const m of t.matchAll(/[“"]([^”"]*)[”"]/g)) dialogChars += (m[1].match(HAN) || []).length
  }
  const perWan = (n) => (han ? +((n * 10000) / han).toFixed(2) : 0)
  const pct = (n) => (han ? +((n * 100) / han).toFixed(2) : 0)
  return {
    文件: files.length,
    汉字: han,
    破折号_万字: perWan(dash),
    比喻标记_万字: perWan(simile),
    平均句长: sentences ? +(han / sentences).toFixed(1) : 0,
    对话占比: pct(dialogChars),
  }
}

function fmt(r) {
  return `汉字 ${String(r.汉字).padStart(7)} ｜ 破折号 ${String(r.破折号_万字).padStart(6)} 个/万字 ｜ 比喻标记 ${String(r.比喻标记_万字).padStart(6)} ｜ 平均句长 ${String(r.平均句长).padStart(5)} ｜ 对话 ${String(r.对话占比).padStart(5)}% ｜ ${r.文件} 文件`
}

function drift() {
  let bad = 0
  for (const which of ['curated', 'our']) {
    const p = metrics.baselinePath(which === 'our' ? 'our' : 'curated')
    if (!fs.existsSync(p)) {
      console.log(`· ${path.basename(p)} —— 没有，跳过`)
      continue
    }
    const j = JSON.parse(fs.readFileSync(p, 'utf8'))
    const dir = which === 'our' ? process.env.WUQIAO_OUR_DIR || '' : path.join(WUQIAO, 'tools/corpus')
    if (!dir) {
      console.log(`· ${path.basename(p)} —— rolling baseline，需 WUQIAO_OUR_DIR 才能查新鲜度`)
      continue
    }
    // corpusHash 的算法在 novel-metrics 里没导出，这里按同样规则重算（basename+size+content，路径排序）
    const crypto = require('node:crypto')
    const h = crypto.createHash('md5')
    const files = collect(dir).filter((f) => f.endsWith('.md'))
    for (const f of [...files].sort()) {
      h.update(path.basename(f))
      h.update(String(fs.statSync(f).size))
      h.update(fs.readFileSync(f))
    }
    const now = h.digest('hex')
    const ok = now === j.corpusHash
    console.log(`${ok ? '✓' : '✗'} ${path.basename(p)} —— ${ok ? '新鲜' : '过期'}（${files.length} 文件，算法 ${j.algorithm}）`)
    if (!ok) {
      bad++
      console.log(`    存的 corpusHash ${j.corpusHash}`)
      console.log(`    现在的        ${now}`)
      console.log('    → 语料已经变过，基线要重算，否则所有"你偏了多少"都不可信')
    }
  }
  process.exit(bad ? 1 : 0)
}

// ── main ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2)
if (argv.includes('--drift') || argv.length === 0) {
  drift()
} else {
  const target = argv.find((a) => !a.startsWith('--'))
  const includeReports = argv.includes('--all')
  const refIdx = argv.indexOf('--ref')
  const refDir = refIdx >= 0 ? argv[refIdx + 1] : path.join(WUQIAO, 'tools/corpus')

  if (!fs.existsSync(target)) {
    console.error(`找不到：${target}`)
    process.exit(1)
  }
  console.log('目标：' + target)
  console.log('  ' + fmt(measure(collect(target, includeReports))))
  if (refDir && fs.existsSync(refDir)) {
    console.log('对照：' + refDir)
    console.log('  ' + fmt(measure(collect(refDir, includeReports))))
  }
}
