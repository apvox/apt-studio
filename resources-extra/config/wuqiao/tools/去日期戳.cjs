#!/usr/bin/env node
/**
 * 去掉注释里的日期戳前缀，保留后面的实质内容。
 *
 * // 修「源码直发后 AI 完全用不了」的根因
 *   ↓
 *   // 「源码直发后 AI 完全用不了」的根因
 *
 * 只处理「日期戳 + 星号 + 可选动词」这个前缀模式，其余原样。
 *
 * 用法：
 *   node 去日期戳.cjs --dry <路径...>     # 只打印将要改什么
 *   node 去日期戳.cjs --write <路径...>   # 实际写入
 */

'use strict'
const fs = require('fs')
const path = require('path')

/* 只删「+ 日期」这段标记本身，**不动后面的任何词**。
 *
 * 反例（曾经写错、已改）：
 *   修 bug（隔离性测试抓到）
 *   如果连「修」一起删 → 「bug（隔离性测试抓到）」——句子坏了。
 *   「修」「重写」「新增」是句子成分，不是标记的一部分。
 */
const PREFIX_RE = /^(\s*(?:\/\/|\/\*|\*|#|>)?\s*)(?:★{1,}\s*)?(20\d{2}[-/]\d{2}(?:[-/]\d{2})?(?:T[\d:]+)?)\s*/

const EXTS = new Set(['.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.md'])
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-electron', 'release', 'release-source', '.backup', 'corpus', '.tools'])

function walk(p, out) {
  let st
  try { st = fs.statSync(p) } catch { return }
  if (st.isDirectory()) {
    if (SKIP_DIRS.has(path.basename(p))) return
    for (const e of fs.readdirSync(p)) walk(path.join(p, e), out)
  } else if (EXTS.has(path.extname(p).toLowerCase())) {
    out.push(p)
  }
}

/* 行内任意位置的「+ 日期」都删掉，只删这一小段。
 *
 * // ===== LLM 配置（模型切换——...） =====
 *   ↓
 *   // ===== LLM 配置（模型切换——...） =====
 *
 * 边界的两个约束：
 *   ① 必须带 —— 正文里的年份（「真机上那次」）不算标记
 *   ② 只吃 + 日期 + 紧随的一个空格，**不吃后面的词**
 */
const INLINE_STAMP_RE = /★{1,}\s*20\d{2}[-/]\d{2}(?:[-/]\d{2})?(?:T[\d:]+)?\s*/g

function processLine(line) {
  if (!/★{1,}\s*20\d{2}[-/]\d{2}/.test(line)) return null
  const had = line
  let newLine = line.replace(INLINE_STAMP_RE, '')
  // 清理：删除标记后可能出现「（）」「（ ）」「(  )」这类空括号
  newLine = newLine.replace(/[（(]\s*[）)]/g, '')
  // 清理：连续两个空格以上压成一个（只处理缩进之后的部分，避免破坏对齐）
  newLine = newLine.replace(/(\S)\s{2,}(\S)/g, '$1 $2')
  // 行尾多余空白
  newLine = newLine.replace(/\s+$/, '')
  if (newLine === had) return null
  if (!newLine.trim() || /^\s*(?:\/\/|\/\*|\*|#|>)\s*$/.test(newLine)) {
    return { newLine: null, removed: had.trim(), after: '（整行只剩标记，删除）' }
  }
  return { newLine, removed: had.trim(), after: newLine.trim() }
}

function main() {
  const args = process.argv.slice(2)
  const write = args.includes('--write')
  const dry = args.includes('--dry') || !write
  const targets = args.filter((a) => !a.startsWith('--'))
  if (!targets.length) {
    console.error('用法: node 去日期戳.cjs [--write|--dry] <路径...>')
    process.exit(2)
  }

  const files = []
  for (const t of targets) walk(t, files)

  let changedFiles = 0
  let changedLines = 0
  let deletedLines = 0
  const samples = []

  for (const f of files) {
    const text = fs.readFileSync(f, 'utf-8')
    const lines = text.split('\n')
    let touched = false
    const out = []
    for (let i = 0; i < lines.length; i++) {
      const r = processLine(lines[i])
      if (!r) { out.push(lines[i]); continue }
      touched = true
      changedLines++
      if (r.newLine === null) {
        deletedLines++
        if (samples.length < 12) samples.push({ file: f, line: i + 1, kind: '删行', before: r.removed, after: '（删除）' })
        continue
      }
      out.push(r.newLine)
      if (samples.length < 12) samples.push({ file: f, line: i + 1, kind: '去前缀', before: r.removed, after: r.newLine.trim() })
    }
    if (touched) {
      changedFiles++
      if (write) fs.writeFileSync(f, out.join('\n'), 'utf-8')
    }
  }

  console.log('')
  console.log(`  ${dry ? '[dry-run] ' : '[已写入] '}扫描 ${files.length} 个文件`)
  console.log(`  将改/已改：${changedFiles} 个文件 · ${changedLines} 行（其中删整行 ${deletedLines}）`)
  console.log('')
  if (samples.length) {
    console.log('  样例：')
    for (const s of samples) {
      console.log(`    ${s.file.split(/[\\/]/).slice(-2).join('/')} L${s.line} [${s.kind}]`)
      console.log(`      前: ${s.before.slice(0, 100)}`)
      console.log(`      后: ${s.after.slice(0, 100)}`)
    }
  }
  console.log('')
  if (dry) console.log('  这是 dry-run。确认无误后加 --write 才会真正改动。')
}

main()
