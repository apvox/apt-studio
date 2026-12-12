#!/usr/bin/env node
/**
 * bookVoiceAudit.js —— 书级人味审计（存在型判据的真正落点）
 *
 * 为什么在书级而不在章级：
 *   章级阈值实测会把 53% 的真人章节误判为报警（弱判别）。
 *   只有把全书加权成一个数，才能跟「真人作者区间」比。
 *   实测（量具 v2，两侧完全相同解析）：
 *     口语标记/千字  真人 0.77 / 0.88 / 0.99 / 1.08 / 1.24（区间 0.77~1.24）
 *                    本书 0.18  →  越界幅度 = 作者间方差的 127%  强判别
 *     对话字数%     越界幅度仅为方差 5%  →  ✗ 不做规则
 *
 * 用法：
 *   node bookVoiceAudit.js "<章节目录>" [--human "<真人语料目录>"]
 *   不传 --human 就只报本书数值和参考基线
 *
 * 退出码：0 = 达标  1 = 越界（口语颗粒低于真人下限）  2 = 扫描失败
 */
const fs = require('fs')
const path = require('path')

// 词表与 novel-core.js 的 VOICE_SPEECH 对齐（审计）：
//   原来这里是**第二份手写的词表**，而且和 novel-core 那份**已经有分歧**
//   （这份漏了 `嗷`）——两份表不同步的后果是章级观察与书级判定**量的不是同一个东西**。
//   现在两侧词表一致。改动后 **BASELINE 那几个数变成了旧量具的历史值**，见下方 。
//   这两份表是手写副本，改一处必须改两处。真要根治得抽成共享模块（未做，待办）。
const SPEECH = /俺|咱|甭|贼|嘎|啥|咋|哪能|撒|咧|嘞|咯|咗|唔|嘿|嗨|嗷|嘛|呗|吧|呢|啊|呀|哇|啦|哦|喔|噢|嗯|唉|哎|诶/g

// BASELINE 是**旧量具**（补词前那套只有方言词的 SPEECH）量出来的，当前**不可信**：
//   0.77 / 0.88 / 0.99 / 1.08 / 1.24 以及"本书 0.18"全部出自旧表。
//   补词（吧/呢/啊/嗯/哦…）后，同一批语料重算会系统性上移。
//   本机实测的**放大比例**（105 章 / 196,467 字，同一批文件、同一口径）：
//       旧表 0.290 处/千字 → 新表 1.512 处/千字  =  **≈ 5.2 倍**
//   为什么不直接把这几个数乘 5.2 写进去：那是**跨语料外推**——
//     0.77~1.24 出自"51 章 / 124,339 字"那批真人语料（本机没有），
//     5.2 出自本机另一批混合书。两批语料的词分布不同，比例不可移植。
//   重标定怎么做（要给结论的人自己去跑）：
//     ① 找到真人语料目录，用**当前表**跑 `node bookVoiceAudit.js <书> --human <真人目录>`
//        —— 脚本会自己算出 lo/hi，把结果填回 BASELINE；
//     ② 同时把 novel-core.js 的 VOICE_SPEECH_MIN 按同一次算出的中点更新。
//   在重标定完成前，本脚本的判据（ratio >= 0.5）**会偏保守** ——
//     分子变大而分母还是旧值，`out = lo - book.per1k` 容易变负 → 倾向报"落在真人区间内"。
//     也就是说它现在**大概率漏报**，不会误伤。知道这一点再解读它的输出。
//   待办未完成，不要为了让输出"看起来对"而随手改这里的数字。
const BASELINE = { lo: 0.77, hi: 1.24, authors: ['0.77', '0.88', '0.99', '1.08', '1.24'], n: 5, sample: '51 章 / 124,339 字（⚠️ 旧量具值，待用当前词表重标定）' }

function bodyLines(file) {
  return fs.readFileSync(file, 'utf8')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n').map(l => l.trim()).filter(l => {
      if (l.length < 6) return false
      if (/^[>#|\[!]/.test(l)) return false
      if (/https?:\/\//.test(l)) return false
      if (/External page content|Copyright|本站小说|笔趣阁|程序自动索引|javascript:|选择背景颜色|夜间模式/.test(l)) return false
      return /[\u4e00-\u9fff]/.test(l)
    })
}

function scanDir(dir, pattern) {
  let files
  try { files = fs.readdirSync(dir).filter(f => pattern.test(f)) } catch (e) { return null }
  let chars = 0, speech = 0, chapters = 0
  const perChapter = []
  for (const f of files) {
    const t = bodyLines(path.join(dir, f)).join('\n')
    const c = t.replace(/\s/g, '').length
    if (c < 300) continue
    const hits = (t.match(SPEECH) || []).length
    chapters++; chars += c; speech += hits
    perChapter.push({ file: f, chars: c, speech: hits, per1k: hits / c * 1000 })
  }
  if (!chapters) return null
  return { chapters, chars, speech, per1k: speech / chars * 1000, perChapter }
}

const argv = process.argv.slice(2)
const dirArg = argv.find(a => !a.startsWith('--'))
const humanIdx = argv.indexOf('--human')
const humanDir = humanIdx >= 0 ? argv[humanIdx + 1] : null
if (!dirArg) {
  console.error('用法: node bookVoiceAudit.js "<章节目录>" [--human "<真人语料目录>"]')
  process.exit(2)
}
const isBook = /第\d+章/.test(fs.readdirSync(dirArg)[0] || '')
const book = scanDir(dirArg, isBook ? /^第\d+章/ : /\.md$/)
if (!book) { console.error(`[失败] 目录里没找到可用章节: ${dirArg}`); process.exit(2) }

console.log('='.repeat(72))
console.log('书级人味审计')
console.log('='.repeat(72))
console.log(`  目标: ${dirArg}`)
console.log(`  规模: ${book.chapters} 章 / ${book.chars.toLocaleString()} 字`)
console.log()

if (humanDir) {
  const humans = {}
  for (const f of fs.readdirSync(humanDir)) {
    if (!f.endsWith('.md')) continue
    const key = ['大奉', '道诡', '十日', '恐怖', '女频'].find(k => f.startsWith(k)) || '其他'
    ;(humans[key] ||= []).push(path.join(humanDir, f))
  }
  const refs = []
  console.log('  真人基线（本次实测）：')
  for (const [k, fl] of Object.entries(humans)) {
    const r = scanDir(path.dirname(fl[0]), /^/) // 占位，下面用逐文件
    let c = 0, s = 0, n = 0
    for (const f of fl) {
      const t = bodyLines(f).join('\n')
      const cc = t.replace(/\s/g, '').length
      if (cc < 300) continue
      n++; c += cc; s += (t.match(SPEECH) || []).length
    }
    if (!n) continue
    const v = s / c * 1000
    refs.push(v)
    console.log(`    ${k.padEnd(8)} ${String(n).padStart(3)} 章   ${v.toFixed(2)} 处/千字`)
  }
  const lo = Math.min(...refs), hi = Math.max(...refs), spread = hi - lo
  const out = lo - book.per1k
  const ratio = out / spread
  console.log()
  console.log('  ★ 判定：口语标记密度')
  console.log(`    真人区间  ${lo.toFixed(2)} ~ ${hi.toFixed(2)}   作者间跨度 ${spread.toFixed(2)}`)
  console.log(`    本书      ${book.per1k.toFixed(2)} 处/千字`)
  console.log(`    越界幅度  ${out.toFixed(2)}  = 作者间跨度的 ${(ratio * 100).toFixed(0)}%`)
  const verdict = ratio >= 0.5 ? '★ 强判别——本书显著低于全部真人作者' : (ratio > 0 ? '弱判别' : '落在真人区间内')
  console.log(`    结论      ${verdict}`)
  if (out > 0 && ratio >= 0.5) {
    console.log()
    console.log('    对策（不是禁令，是把「缺的」补回来）：')
    console.log('      ① 给主要人物各挂一个固定口头禅（口语标记的载体是人，不是词）')
    console.log('      ② 台词收尾允许语气词——优先高频那几个：吧 / 呢 / 啊 / 嗯 / 嘛 / 呗 / 哦 / 呀')
    console.log('      ③ 方言按「刀刃制」用：每段最多一个，落在动作或器物上，不落在情绪上')
    console.log('         （出处：李春平《光明日报》2024-05-01——如无必要一定不用，用则一针见血）')
  }
  process.exit(out > 0 && ratio >= 0.5 ? 1 : 0)
} else {
  console.log(`  口语标记密度  ${book.per1k.toFixed(2)} 处/千字`)
  console.log(`  零命中章节    ${book.perChapter.filter(c => c.speech === 0).length} / ${book.chapters}`)
  console.log()
  console.log(`  参考基线（5 真人作者实测：${BASELINE.authors.join(' / ')}）`)
  console.log(`  本书 ${book.per1k.toFixed(2)}  ${book.per1k < BASELINE.lo ? `⚠ 低于真人下限 ${BASELINE.lo}，差 ${(BASELINE.lo / book.per1k).toFixed(1)} 倍` : '在真人区间内'}`)
  console.log()
  console.log('  口语最少的 10 章（先从这几章改）：')
  for (const c of book.perChapter.slice().sort((a, b) => a.per1k - b.per1k).slice(0, 10)) {
    console.log(`    ${c.file.padEnd(28)} ${c.per1k.toFixed(2)} 处/千字  ${c.speech} 处 / ${c.chars} 字`)
  }
}
