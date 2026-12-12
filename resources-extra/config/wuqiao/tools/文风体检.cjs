#!/usr/bin/env node
/**
 * 文风体检 —— 命令行壳子。**指标算法只有一份**：novel-core.checkStyle。
 *
 * ## 这个文件现在只做三件事
 *
 *   1. 读文件 / 读 stdin 的章节
 *   2. 把 novel-core.checkStyle 的结果打印成表
 *   3. `--selftest`：拿一段真人原句 + 一段 AI 造的场景，看量具能不能分开
 *
 * ## 为什么砍掉自己那份实现
 *
 * 这里原来抄了一份分句器、动作词表、自由间接词表、象征词表——和 novel-core 里那份
 * 各自漂移：对话句判据两边都错（剥引号在判对话之前 → dialoguePct 恒 0），
 * 而写章用的是 novel-core 那份，于是"你看到的数"和"判你命的数"是两套。
 * 同一件事只许有一个定义。
 *
 * ## 用法
 *
 *   node 文风体检.cjs <章节.md>
 *   node 文风体检.cjs --selftest
 *
 * ## 读数的态度
 *
 * 这些都是**计数事实**，不是判决。动作密度/自由间接这类比例在作者自己身上
 * 已经证明过区分度不足（真书两章都是 0.07，分不出来）。所以：
 * 报数字、指到具体句子，改不改由作家定。
 */

const fs = require('fs')
const path = require('path')
const core = require('./novel-core.js')

function analyze(text, label) {
  const r = core.checkStyle(text)
  const sents = core.splitSentences(text) || []
  const avgLen = sents.length ? sents.reduce((a, s) => a + s.length, 0) / sents.length : 0
  return { label, chars: String(text || '').length, avgLen, ...r }
}

function report(r) {
  if (r.error) {
    console.log(`  x ${r.label}: ${r.error}`)
    return
  }
  console.log(`\n${'='.repeat(70)}`)
  console.log(`${r.label}`)
  console.log('='.repeat(70))
  console.log(`  ${r.chars} 字 / ${r.sents} 句 / 平均句长 ${r.avgLen.toFixed(1)}`)
  console.log('')
  console.log(`  动作句占比      ${r.motionPct.toFixed(1).padStart(5)}%`)
  console.log(`  动作密度        ${r.motionDensity.toFixed(2).padStart(5)}`)
  console.log(`  自由间接句      ${r.freeIndirectPct.toFixed(1).padStart(5)}%`)
  console.log(`  对话句          ${r.dialoguePct.toFixed(1).padStart(5)}%`)
  console.log('')
  if (r.pass) {
    console.log('  没有越界项（这只表示没踩到那几条计数线，不表示写得好）')
  } else {
    console.log(`  越界项 ${r.problems.length} 条：`)
    for (const p of r.problems) console.log(`      · ${p}`)
  }
}

// ==================== 自检：量具准不准 ====================

const SELFTEST_SAMPLES = {
  /* 自写样本，不引任何已出版文本：短段、有对话、动作具体、不解释情绪。
     自检要的是"真人写法 vs 一步一步的 AI 写法"的对照，不需要拿别人的书当标尺。 */
  '真人·样本': `老周把扳手搁在机床上，没抬头："这台谁动的。"

我说我动的，轴承响，加了两滴油。

老周这才看我一眼，眼白里全是红丝。他把手套脱下来，一只一只塞进裤兜，才伸手去摸那根轴。

"响的是里面。"他说，"油加在外头。"

我没接话。车间里就剩顶灯嗡嗡响，铁屑在鞋底下沙沙地响。

他转身去工具柜翻东西，背对着我丢下一句："明天八点，把它拆了。"`,

  'AI·一步一步的典型': `周砚在对面坐下，倒了碗凉茶，没喝，手指在碗沿上摩挲了两圈，才开口："货是十五号夜里丢的。仓库里存的是给下游的备件，一共三千八百件，走的是西线，卡车。"

"车开到砖窑那段，天已经黑透了。押车的说，当时听见车斗里有动静，像是什么东西在刮铁皮。司机下去看，车斗里黑，点了手电，没看出什么。再上车，车就歪了。"

老陈打断他："歪了？"

"轮胎瘪了。气漏得快，车歪在路边，货散了一地。装卸工下去捡，捡回来只剩空箱子。"

周砚手指敲了敲桌面，没说话。

老陈看他一眼，继续道："押车的姓吴，当时就报了警。"

周砚把茶碗端起来，又放下。

周砚没再问，站起来走到窗边，把窗推开一条缝。

他背对着老陈，问："那四个人，现在还在厂里？"

周砚把窗关上，转回身，看着老陈。

周砚在屋里走了两步，突然停下。`,
}

function selftest() {
  console.log('='.repeat(70))
  console.log('量具自检 —— 真人 vs AI 能不能分开')
  console.log('='.repeat(70))

  const results = []
  for (const [label, text] of Object.entries(SELFTEST_SAMPLES)) {
    const r = analyze(text, label)
    report(r)
    results.push(r)
  }

  const human = results.find((r) => r.label.includes('真人'))
  const ai = results.find((r) => r.label.includes('AI'))

  console.log('\n' + '='.repeat(70))
  console.log('一致性（只验「判定项会不会误伤真人」，不给文风打分）')
  console.log('='.repeat(70))

  // 观测值只报不做判定：动作密度/自由间接已确认区分度不足（见 novel-core.checkStyle 注释）
  console.log(`  · 动作密度   真人 ${human.motionDensity.toFixed(2)} / AI ${ai.motionDensity.toFixed(2)}  （观测值）`)
  console.log(`  · 对话句     真人 ${human.dialoguePct.toFixed(1)}% / AI ${ai.dialoguePct.toFixed(1)}%`)
  console.log(`  · 自由间接   真人 ${human.freeIndirectPct.toFixed(1)}% / AI ${ai.freeIndirectPct.toFixed(1)}%  （观测值）`)

  /* 现在 checkStyle 的判定项只剩两条：连续 3 句纯动作、象征性收尾。
   * 这里验的就是这两条会不会误伤真人文本——会误伤，就不能当判据。 */
  let ok = true
  const aiRuns = ai.consecutiveMotion.filter((c) => c.count >= 3).length
  const humanRuns = human.consecutiveMotion.filter((c) => c.count >= 3).length
  console.log(`  · 连续动作 ≥3 句：真人 ${humanRuns} 处 / AI ${aiRuns} 处`)
  if (humanRuns > 0) {
    console.log('  x 真人样本也有连续动作 —— 这条会误伤真人，不能当判据')
    ok = false
  }
  console.log(`  · 象征收尾：真人 ${human.symbolicHit.length ? '命中（' + human.symbolicHit.join('、') + '）' : '无'} / AI ${ai.symbolicHit.length ? '命中' : '无'}`)
  if (human.symbolicHit.length) {
    console.log('  x 真人样本也命中了象征词 —— 会把真人误判成 AI 腔')
    ok = false
  }

  console.log('')
  console.log(ok ? '  量具没坏（这是一致性检查，不是质量判定）' : '  量具会误伤真人，别拿它当判据')
  process.exit(ok ? 0 : 1)
}

// ==================== 入口 ====================

const arg = process.argv[2]

if (!arg || arg === '--selftest') {
  selftest()
} else {
  const p = path.resolve(arg)
  if (!fs.existsSync(p)) {
    console.error(`文件不存在: ${p}`)
    process.exit(1)
  }
  const text = fs.readFileSync(p, 'utf-8')
  const r = analyze(text, path.basename(p))
  report(r)
  process.exit(r.pass ? 0 : 2)
}
