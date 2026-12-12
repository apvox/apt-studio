#!/usr/bin/env node
/**
 * 解释性残留检测器（explanatory-residue）
 *
 * 判据：「每一行注释都得挣到自己的位置」。
 * 这个脚本只抓「没挣到位置」的那几类，不评价注释质量。
 *
 * 用法：
 *   node 检测解释性残留.cjs <目录或文件> [更多路径...]
 *   node 检测解释性残留.cjs --quiet          # 只输出计数
 *
 * 退出码：0 = 干净；1 = 有残留
 */

'use strict'

const fs = require('fs')
const path = require('path')

// ── 规则：每条都要能举出「为什么这是残留」的例子 ──

const RULES = [
  {
    id: 'history-narrative',
    label: '变更叙事（原来→现在）',
    // 「原来/以前/之前/旧版」与「改/换/删/移/修」出现在同一行或相邻 1 行
    test: (lines, i) => {
      const line = lines[i]
      const win = [line, lines[i + 1] || ''].join(' ')
      const past = /(原来|以前|之前|旧版|旧规则|旧写法|原先|早先)/
      const change = /(改成|改为|换成|换为|删掉|删除|移除|移出|重写|废弃|作废|推翻|过时)/
      if (!past.test(line)) return false
      // 「旧版 + 写的/内容/章节」说的是**章节内容的版本**，不是旧代码 → 不算残留
      if (/旧版(的)?(写|内容|章节|稿)/.test(line)) return false
      // 「你之前要过的 / 用户之前说过」说的是**对话历史**，不是代码历史 → 不算残留
      if (/(你|用户|作家)(之前|以前|原来)(明确)?(要|说|提|定)/.test(line)) return false
      // 「所以这里不引用原文」这类对比说明，不是变更叙事
      if (/所以这里(不再|不)引用原文/.test(line)) return false
      // 「会误导下一个读这段注释的人」= 解释为什么留名字，不是历史
      if (/会误导.*读这段注释/.test(line)) return false
      return change.test(win)
    },
    hint: '只保留「现在为什么这样」，历史去 git log',
  },
  {
    id: 'date-stamp',
    label: '日期戳/版本戳',
    // / / 修
    test: (lines, i) => /★{1,}\s*20\d{2}[-/]\d{2}([-/]\d{2})?/.test(lines[i]),
    hint: '注释里不需要时间戳；要追溯用 git blame',
  },
  {
    id: 'pitfall-story',
    label: '踩坑故事',
    test: (lines, i) =>
      /(我第一版|第一版我|我最初|我原来写|我一开始|当时我写|踩了个坑|踩了个 bug|后来发现)/.test(lines[i]),
    hint: '那是 PR 描述的事，不是代码注释',
  },
  {
    id: 'self-referential',
    label: '自我指涉的元叙述',
    test: (lines, i) =>
      /(这份文件现在|本文件现在只|这里只保留|下面只留|已从.{0,12}移出|从.{0,12}移出)/.test(lines[i]),
    hint: '读者只需要知道「有什么」，不需要知道「为什么只剩这些」',
  },
  {
    id: 'change-comment',
    label: '「改注释」类元叙述',
    test: (lines, i) => /(?<!一)改注释[：:]|注释已更新|这段注释是|原来的注释|注释写的是/.test(lines[i]),
    hint: '注释的注释 = 双倍残留',
  },
]

// ── 豁免：这些内容出现时整行跳过（可能是合法的「现在时理由」） ──
const EXEMPT_PATTERNS = [
  /^\s*$/,                        // 空行
  /^\s*#{1,6}\s/,                 // markdown 标题
  /^\s*\|/,                       // 表格
  /^\s*```/,                      // 代码围栏
]

const EXTS = new Set(['.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.md'])
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-electron', 'release',
  'release-source', '.backup', 'corpus', 'Temp', '.tools'])
// 备份目录（_bak-* / *.bak-*）一律不扫：它们本来就是改动前的快照
const SKIP_RE = /(^_bak-)|(\.bak-)/

function walk(p, out) {
  let st
  try { st = fs.statSync(p) } catch { return }
  if (st.isDirectory()) {
    const base = path.basename(p)
    if (SKIP_DIRS.has(base) || SKIP_RE.test(base)) return
    for (const e of fs.readdirSync(p)) walk(path.join(p, e), out)
  } else if (EXTS.has(path.extname(p).toLowerCase())) {
    out.push(p)
  }
}

// 检测器自己、以及去掉日期戳的工具：它们的正则/规则定义里必然出现
// 「原来」「我第一版」这类词（那是判据本身），不该算残留。
const SELF_SKIP = /(检测解释性残留|去日期戳)\.cjs$/

function scanFile(file) {
  if (SELF_SKIP.test(file)) return []
  let text
  try { text = fs.readFileSync(file, 'utf-8') } catch { return [] }
  const lines = text.split('\n')
  const hits = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (EXEMPT_PATTERNS.some((re) => re.test(raw))) continue
    // 以 ❌ 开头的是「教学反例」：教人别这么写，本身不是残留
    if (/^\s*(?:\/\/|\*|>)?\s*❌/.test(raw)) continue
    for (const rule of RULES) {
      let ok = false
      try { ok = rule.test(lines, i) } catch { ok = false }
      if (ok) {
        hits.push({ line: i + 1, rule: rule.id, label: rule.label, hint: rule.hint, text: raw.trim().slice(0, 110) })
        break // 一行只报一次，取第一条命中的规则
      }
    }
  }
  return hits
}

function main() {
  const args = process.argv.slice(2)
  const quiet = args.includes('--quiet')
  const targets = args.filter((a) => !a.startsWith('--'))
  if (targets.length === 0) {
    console.error('用法: node 检测解释性残留.cjs <目录或文件> [...]')
    process.exit(2)
  }

  const files = []
  for (const t of targets) walk(t, files)

  const byRule = {}
  let total = 0
  const perFile = []

  for (const f of files) {
    const hits = scanFile(f)
    if (hits.length) {
      total += hits.length
      perFile.push({ file: f, hits })
      for (const h of hits) {
        byRule[h.rule] = (byRule[h.rule] || 0) + 1
      }
    }
  }

  if (!quiet) {
    console.log('')
    console.log('  解释性残留检测 · ' + files.length + ' 个文件')
    console.log('  ' + '='.repeat(70))
    if (total === 0) {
      console.log('  ✓ 未发现解释性残留')
    } else {
      for (const { file, hits } of perFile) {
        console.log('')
        console.log('  ' + file)
        for (const h of hits) {
          console.log(`    L${h.line} [${h.label}]`)
          console.log(`      ${h.text}`)
        }
      }
      console.log('')
      console.log('  ' + '─'.repeat(70))
      console.log('  按类型统计：')
      for (const [k, v] of Object.entries(byRule).sort((a, b) => b[1] - a[1])) {
        const r = RULES.find((x) => x.id === k)
        console.log(`    ${String(v).padStart(3)}  ${r ? r.label : k}`)
        if (r) console.log(`         → ${r.hint}`)
      }
    }
    console.log('')
  }

  console.log(`  残留总数: ${total}（${files.length} 个文件）`)
  process.exit(total === 0 ? 0 : 1)
}

main()
