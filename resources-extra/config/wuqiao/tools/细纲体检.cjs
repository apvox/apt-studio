#!/usr/bin/env node
/**
 * 细纲节奏体检 —— 查「连续独处节拍」
 *
 * ## 为什么有这个
 *
 * 实测发现（同一场景、同一模型、只换设定）：
 *   电梯场景（外卖员 + 沉默乘客，有人在场）   动作密度 0.06
 *   殡仪馆场景（沈砚一个人值夜班，没人说话） 动作密度 0.47   -> 8 倍
 *
 * 结论：场景里没人说话时，模型只能用动作填。
 *
 * ## 判据（定义只有一份：novel-core 的 checkBeats）
 *
 * · 连续独处节拍 <= 2
 * · 独处节拍占比 <= 60%
 *
 * 这个文件原来自己抄了一份解析器，要求 `## 节拍` 段 + `N. **标题**` 行尾结束。
 *   而实际细纲写的是 `- 节拍：` + `1. **一问**（在场：…）正文` —— 于是对真书恒「跳过」、
 *   脚本恒 exit 2。现在统一走 novel-core.checkBeats，两种写法都认，
 *   而且逐拍读 `（在场：…）`，比"整章名单里谁出现过"准得多。
 *
 * ## 用法
 *
 *   node 细纲体检.cjs <细纲.md>            # 全书每章各查一次
 *   node 细纲体检.cjs <细纲.md> --chapter 3  # 只查第 3 章
 */

const fs = require('fs')
const path = require('path')
const core = require('./novel-core.js')

function main() {
  const args = process.argv.slice(2)
  const file = args.find((a) => !a.startsWith('--'))
  const ci = args.indexOf('--chapter')
  const only = ci >= 0 ? Number(args[ci + 1]) : null

  if (!file) {
    console.error('用法: node 细纲体检.cjs <细纲.md> [--chapter N]')
    process.exit(1)
  }
  const p = path.resolve(file)
  if (!fs.existsSync(p)) {
    console.error('文件不存在: ' + p)
    process.exit(1)
  }

  const text = fs.readFileSync(p, 'utf-8')
  // 按「## 第N章」切块（细纲.md 的章节块就是这么开的）
  const blocks = []
  const re = /^##\s*第\s*(\d+)\s*章[^\n]*\n([\s\S]*?)(?=^##\s*第\s*\d+\s*章|(?![\s\S]))/gm
  let m
  while ((m = re.exec(text)) !== null) {
    blocks.push({ n: Number(m[1]), body: m[0] })
  }
  if (!blocks.length) {
    console.error('没找到「## 第N章」块——细纲文件的章节标题要写成 `## 第N章《章名》`')
    process.exit(1)
  }

  console.log('='.repeat(64))
  console.log(path.basename(p) + '  —— 细纲节奏体检（判据: novel-core.checkBeats）')
  console.log('='.repeat(64))

  let bad = 0
  let thin = 0
  for (const b of blocks) {
    if (only && b.n !== only) continue
    const r = core.checkBeats(b.body)
    if (r.reason) {
      console.log(`  第${String(b.n).padStart(3)}章  ─  ${r.reason}`)
      continue
    }
    const mark = r.pass ? 'OK' : 'X '
    console.log(
      `  ${mark} 第${String(b.n).padStart(3)}章  ${r.beats} 拍 · 独处 ${r.soloCount} 拍 (${r.soloPct}%) · 最长连续独处 ${r.maxConsecutiveSolo}`,
    )
    for (const pr of r.problems || []) console.log('        · ' + pr)
    if (!r.pass) bad++

    /* 厚不厚：具体物（金额/日期/时间/带量词的数量）够不够 3 个。
     *   实测：同样的"两人见面吃冰淇淋"，设定只写事件 → 600 字要求写出 918 字，
     *   模型自己发明"早到十分钟/两杯没动/收银员说已付"；写明"欠十一万/欠条三个月/
     *   明天九点竞聘/冰柜今天拉走" → 637 字，一句填充都没有。 */
    const th = core.checkPlanThickness(b.n, path.dirname(path.dirname(p)))
    if (th.count < 3) {
      thin++
      console.log(`        ! 具体物只有 ${th.count} 个（要 ≥3）：${th.items.join('、') || '一个都没有'}`)
      console.log('          → 这一章会靠"编"来填：模型只能自己发明细节，编出来的就是废话。')
      console.log('          → 补三个能对上的东西：欠多少钱 / 欠条放了多久 / 几点要去哪 / 谁的什么东西在谁手上。')
    }
  }

  console.log('')
  if (bad) {
    console.log(`  ${bad} 章有连续独处问题：把某一拍改成"两个人在场"（哪怕只是门口有人搭一句话）。`)
  }
  if (thin) {
    console.log(`  ${thin} 章设定太薄（具体物 <3）：这是"废话"的根，先补东西再写。`)
  }
  if (bad || thin) process.exit(2)
  console.log('  没有连续独处问题；每章具体物都够 3 个。')
}

main()
