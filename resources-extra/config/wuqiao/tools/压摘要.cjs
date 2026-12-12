#!/usr/bin/env node
/**
 * 压摘要 —— 把各分段摘要压成「每章一句」，生成 小说资料/章节摘要_精简.md
 *
 * ## 为什么必须有这个脚本
 *
 * `novel_read_state` 的「前情_远章每章一句」只读 `章节摘要_精简.md`。
 * 而这本书的摘要是分段存的（章节摘要.md / 章节摘要_16-30章.md / … / 章节摘要_61-90章.md），
 * **没有任何代码写这个"精简"文件** —— 于是那一栏永远是空的，写手只拿到最近三章，
 * 再往前的衔接全靠猜（而且它自己不会发现）。
 *
 * ## 做法（确定性，不调模型）
 *
 * 读所有 `章节摘要*.md`（含分段），按「### 第N章」切块，每块压成一句：
 *   · 取第一句完整的话（到第一个句号/问号/叹号为止）
 *   · 超过 80 字就截到 80 字（与下方正文实现对齐）
 *   · 跳过"精简"文件本身（避免自己吃自己）
 * 同章多份时以**文件名自然顺序靠后者**为准（新写的覆盖旧的）。
 *
 * ## 用法
 *
 *   node 压摘要.cjs                  # 处理当前书
 *   node 压摘要.cjs --dir <书目录>
 *   node 压摘要.cjs --check          # 只报告，不写
 */

const fs = require('fs')
const path = require('path')

const args = process.argv.slice(2)
const CHECK = args.includes('--check')
const di = args.indexOf('--dir')
let BOOK = di >= 0 ? args[di + 1] : ''
if (!BOOK) {
  // 与 novel-core 的 projectDir 同一套判据：指针文件 → cwd → 往上 3 层
  const os = require('os')
  try {
    const cb = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.wuqiao', 'current-book.json'), 'utf-8'))
    if (cb && cb.path) BOOK = cb.path
  } catch { /* 没有指针就走 cwd */ }
  if (!BOOK) BOOK = process.cwd()
}
if (!fs.existsSync(BOOK)) {
  console.error('书目录不存在: ' + BOOK)
  process.exit(1)
}
const INFO = path.join(BOOK, '小说资料')
if (!fs.existsSync(INFO)) {
  console.error('这不是一本书（没有 小说资料/）：' + BOOK)
  process.exit(1)
}

const OUT = path.join(INFO, '章节摘要_精简.md')
const files = fs.readdirSync(INFO)
  .filter((f) => /^章节摘要.*\.md$/.test(f) && f !== '章节摘要_精简.md')
  .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN', { numeric: true }))

const perChapter = new Map()   // 章号 → 一句话（后读到的覆盖前面的）
for (const f of files) {
  const text = fs.readFileSync(path.join(INFO, f), 'utf-8')
  // 标题可能带书名：《第3章《已完成》》——所以「第N章」后面允许跟任何非换行字符
  for (const m of text.matchAll(/###\s*第(\d+)章[^\n]*\n([\s\S]*?)(?=\n###\s*第\d+章|$)/g)) {
    const num = parseInt(m[1], 10)
    if (!Number.isInteger(num)) continue
    const body = m[2].replace(/\s+/g, ' ').trim()
    if (!body) continue
    /* 每章一句 ≤80 字：从开头取，尽量在标点处收口（不要拦腰砍）。
     *   摘要块的正文本来就是"这一章发生了什么"的浓缩，取开头 80 字比取"第一句"
     *   保真得多——很多章的第一句只有"案三开篇。"五个字。 */
    let one = body.slice(0, 80)
    if (body.length > 80) {
      const cut = Math.max(one.lastIndexOf('。'), one.lastIndexOf('，'), one.lastIndexOf('；'), one.lastIndexOf('、'))
      if (cut >= 30) one = one.slice(0, cut)
    }
    perChapter.set(num, one.trim())
  }
}

const nums = [...perChapter.keys()].sort((a, b) => a - b)
console.log('书：' + BOOK)
console.log('读到摘要文件 ' + files.length + ' 个，覆盖 ' + nums.length + ' 章' +
  (nums.length ? '（第 ' + nums[0] + '-' + nums[nums.length - 1] + ' 章）' : ''))

if (!nums.length) {
  console.log('没有可压的摘要块——检查 小说资料/章节摘要.md 里是不是 `### 第N章` 开头')
  process.exit(1)
}

const lines = ['# 章节摘要（精简版 · 每章一句）', '', '> 由 压摘要.cjs 生成；改摘要后重跑一次即可。', '']
for (const n of nums) lines.push('### 第' + n + '章', perChapter.get(n), '')
const out = lines.join('\n')

if (CHECK) {
  const old = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf-8') : ''
  console.log(old === out ? '✓ 已是最新（' + nums.length + ' 章）' : '✗ 需要重新生成')
  process.exit(old === out ? 0 : 2)
}

/* 不许覆盖出"更少的章"。
 *   这本书的 章节摘要_精简.md 可能是别人用更好的办法做的（现有 150 章）。
 *   如果这次只解析出 20 章，说明摘要块的格式我没认全 —— 覆盖就是把好东西换成坏的。
 *   只允许"覆盖成更多章"，或者加 --force。 */
if (fs.existsSync(OUT) && !args.includes('--force')) {
  const old = fs.readFileSync(OUT, 'utf-8')
  const oldNums = [...old.matchAll(/###\s*第(\d+)章/g)].map((m) => parseInt(m[1], 10))
  if (oldNums.length > nums.length) {
    console.error('拒绝覆盖：现有文件有 ' + oldNums.length + ' 章，这次只解析出 ' + nums.length + ' 章。')
    console.error('  可能摘要块的标题格式没认全（现在认 ### 第N章 开头、后面可带《书名》）。')
    console.error('  确认要覆盖就加 --force。')
    process.exit(3)
  }
  /* 章数一样也要看体量：现有文件如果是别人用更好的办法压的（每条 150+ 字），
   *   这次压出来每条 40 字——覆盖就是把好东西换成坏的。低于七成一律拒绝。 */
  if (old.length > 0 && out.length < old.length * 0.7) {
    console.error('拒绝覆盖：现有文件 ' + old.length + ' 字符，这次只有 ' + out.length + ' 字符（体量掉太多）。')
    console.error('  确认要覆盖就加 --force。')
    process.exit(3)
  }
}

fs.writeFileSync(OUT, out, 'utf-8')
console.log('✓ 已写入 ' + path.join('小说资料', '章节摘要_精简.md') + '（' + out.length + ' 字符）')
console.log('  写章前的 read_state 从此能带上「远章每章一句」了。')
