#!/usr/bin/env node
/**
 * 真人原句核对 —— 段落池里的每一段必须**逐字来自语料，一个字都不许改**
 *
 * ## 为什么
 *
 * 这些段落是喂给模型的"文风示范"。示范被改过一个字，模型学的就是改过的东西。
 * 更糟的是：改的方式如果是"把啰嗦的句子删掉"，删掉的恰好是真人文本里的
 * 反应句、独白、拟声——也就是人味本身。
 *
 * 实测32 段里有 9 段被删过中间句子、1 段被换了标题。
 * （具体样本文字不在此列出：那是作者的语料，不随仓库/安装包分发。）
 * 这些段落全部已恢复成原文逐字。
 *
 * ## 判据
 *
 *   · 样本必须是 corpus 某段原文的**连续子串** → 通过
 *   · 只是头尾被切 → 也通过（切段落是允许的）
 *   · 中间少了字、或多出字 → 失败（缺字=删过，多字=改过）
 *
 * ## 用法
 *
 *   node 真人原句核对.cjs            # 全量核对
 *   node 真人原句核对.cjs --quiet    # 只输出结论
 */

const fs = require('fs')
const path = require('path')

const HERE = __dirname
// 语料不再随包分发，解析规则与 novel-metrics.js 同一份：
//   开发机自带 corpus/ → WUQIAO_CORPUS_DIR → Documents/WuQiao/corpus
const { resolveCorpusDir } = require(path.join(HERE, 'novel-metrics.js'))
const PASS_DIR = path.join(HERE, '..', 'skills/novel-style/references/passages')
const CORPUS_DIR = resolveCorpusDir()
const QUIET = process.argv.includes('--quiet')

const strip = (s) => String(s || '').replace(/\s+/g, '')

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.md')) out.push(p)
  }
  return out
}

function loadCorpus() {
  const files = []
  if (!fs.existsSync(CORPUS_DIR)) return []
  walk(CORPUS_DIR, files)
  return files.map((f) => ({ file: path.basename(f), text: strip(fs.readFileSync(f, 'utf-8')) }))
}

function parsePassages(text) {
  const out = []
  const parts = String(text || '').split(/\n##\s+/)
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i]
    const nl = seg.indexOf('\n')
    if (nl < 0) continue
    const head = seg.slice(0, nl).trim()
    // 只认 `xxx-1（书名）` 这种真段落标题；`## 对白规则（…）` 是规则块，不是样本
    if (!/^[A-Za-z][\w-]*\s*-\s*\d+/.test(head)) continue
    out.push({ head, body: strip(seg.slice(nl + 1)) })
  }
  return out
}

/** 最短编辑脚本：算出「原文有但样本没有」和「样本有但原文没有」的字符 */
function diff(orig, sample) {
  const n = orig.length
  const m = sample.length
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = orig[i] === sample[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  let i = 0
  let j = 0
  const missing = []   // 原文有、样本没有
  const extra = []     // 样本有、原文没有
  const missingAt = []
  while (i < n && j < m) {
    if (orig[i] === sample[j]) { i++; j++; continue }
    if (dp[i + 1][j] >= dp[i][j + 1]) { missing.push(orig[i]); missingAt.push(i); i++ }
    else { extra.push(sample[j]); j++ }
  }
  while (i < n) { missing.push(orig[i]); missingAt.push(i); i++ }
  while (j < m) { extra.push(sample[j]); j++ }
  return { missing, extra, missingAt }
}

/** 在语料里找包含该样本「最长逐字片段」的那本，并返回该处原文窗口 */
function locate(corpus, body) {
  // 取中段 40 字当锚点（避开首尾可能被切的地方）
  const mid = Math.floor(body.length / 2)
  const anchors = [body.slice(mid, mid + 40), body.slice(Math.max(0, mid - 20), mid + 20), body.slice(0, 40)]
  for (const anchor of anchors) {
    if (anchor.length < 12) continue
    for (const bk of corpus) {
      const idx = bk.text.indexOf(anchor)
      if (idx < 0) continue
      const start = Math.max(0, idx + 40 - (mid + 40))
      return { book: bk.file, text: bk.text.slice(start, start + body.length + 120) }
    }
  }
  return null
}

function main() {
  const corpus = loadCorpus()
  if (!corpus.length) {
    console.error('找不到语料目录：' + CORPUS_DIR)
    console.error('把你的 .md 放进去，或设环境变量 WUQIAO_CORPUS_DIR 指到别的目录。')
    process.exit(1)
  }

  if (!fs.existsSync(PASS_DIR)) {
    console.error('找不到样本池目录：' + PASS_DIR)
    console.error('发布版不带样本池（里面有他人小说正文）。只有开发机保留时才跑得动这项核对。')
    process.exit(1)
  }

  const files = fs.readdirSync(PASS_DIR).filter((f) => f.endsWith('.md'))
  let checked = 0
  const problems = []

  for (const f of files) {
    const blocks = parsePassages(fs.readFileSync(path.join(PASS_DIR, f), 'utf-8'))
    for (const b of blocks) {
      checked++
      if (b.body.length < 40) continue
      if (corpus.some((c) => c.text.includes(b.body))) continue   // 逐字命中

      const loc = locate(corpus, b.body)
      if (!loc) { problems.push({ file: f, head: b.head, kind: '找不到出处', detail: '' }); continue }
      const d = diff(loc.text, b.body)
      if (d.extra.length) {
        problems.push({ file: f, head: b.head, kind: '被改写过（样本多出字）', detail: d.extra.join('').slice(0, 40) })
        continue
      }
      // 只少字：判断是不是头尾截断（缺的字都在前 40 或后 40 之内）
      const inMiddle = d.missingAt.filter((p) => p > 30 && p < loc.text.length - 30)
      if (inMiddle.length) {
        const gapFrom = Math.min(...inMiddle)
        const gapTo = Math.max(...inMiddle)
        const gap = loc.text.slice(gapFrom, gapTo + 1).replace(/\n/g, ' ').slice(0, 60)
        problems.push({ file: f, head: b.head, kind: '中间少了原文的字', detail: '「' + gap + '」' })
      }
    }
  }

  if (!QUIET) {
    console.log('='.repeat(70))
    console.log('真人原句核对 —— 样本必须逐字来自语料')
    console.log('='.repeat(70))
    console.log('语料 ' + corpus.length + ' 个文件 / 样本 ' + checked + ' 段')
  }
  if (problems.length === 0) {
    console.log('\n✓ 全部逐字一致（' + checked + ' 段）')
    process.exit(0)
  }
  console.log('\n✗ ' + problems.length + ' 段对不上：')
  for (const p of problems) {
    console.log('  · ' + p.file + ' · ' + p.head + ' —— ' + p.kind + (p.detail ? '：' + p.detail : ''))
  }
  console.log('\n改法：去 corpus 里把原文找出来整体替换（不许只删不补，也不许顺手润色）。')
  process.exit(1)
}

main()
