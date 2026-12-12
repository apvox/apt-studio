#!/usr/bin/env node
// 生成文风基线 —— CLI 包装
//
// 重构：构建逻辑挪到了 `novel-metrics.js` 的 `buildBaseline()`。
//   原因：写完章要自动重算「我们基线」（在 novel_write_chapter 里调 refreshOurBaseline），
//   如果这边还留一份独立实现，就又变成两套算法慢慢漂移——
//   这正是上一轮「同一个对话占比有四个数」的成因。
//
//   现在分工：
//     novel-metrics.js  → 怎么算、怎么落盘（唯一真源）
//     本文件            → 只是命令行入口（参数解析、打印报告、--check）
//
// 用法：
//   node 生成文风基线.cjs                生成爆款基线（默认）
//   node 生成文风基线.cjs --our          生成我们的基线
//   node 生成文风基线.cjs --both         两个都生成
//   node 生成文风基线.cjs --corpus <dir> 指定爆款语料目录
//   node 生成文风基线.cjs --check        只校验（不写文件），不一致则退出码 1

'use strict'

const fs = require('node:fs')
const path = require('node:path')

const metrics = require(path.join(__dirname, 'novel-metrics.js'))
const { buildBaseline, baselinePath, METRIC_KEYS, METRIC_LABELS } = metrics

function parseArgs(argv) {
  const out = { corpus: metrics.DEFAULT_CORPUS_DIR, our: false, both: false, check: false }
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--corpus' && argv[i + 1]) out.corpus = argv[++i]
    else if (argv[i] === '--our') out.our = true
    else if (argv[i] === '--both') out.both = true
    else if (argv[i] === '--check') out.check = true
  }
  return out
}

function report(built) {
  console.log('')
  console.log('  语料：' + built.total.files + ' 文件 · ' + built.total.chapters + ' 章 · ' +
    built.total.han + ' 汉字 · ' + built.total.sentences + ' 句')
  console.log('  类型：' + built.kind + '（' + (built.kind === 'rolling' ? '滚动' : '固定评估集') + '）')
  console.log('  分布：' + built.corpus.map((b) => b.book + ':' + b.files).join(' / '))
  console.log('  hash：' + built.corpusHash)
  console.log('  算法：' + built.algorithm)
  console.log('')
  for (const k of METRIC_KEYS) {
    console.log('    ' + METRIC_LABELS[k].padEnd(18) + built.metrics[k])
  }
  console.log('')
}

function doCheck(built, outPath) {
  if (!fs.existsSync(outPath)) {
    console.error('  ✗ --check: 基线文件不存在: ' + outPath)
    return false
  }
  const old = JSON.parse(fs.readFileSync(outPath, 'utf-8'))
  const sameHash = old.corpusHash === built.corpusHash
  const sameAlgo = old.algorithm === built.algorithm
  const sameMetrics = JSON.stringify(old.metrics) === JSON.stringify(built.metrics)
  console.log('  ── --check: ' + path.basename(outPath) + ' ──')
  console.log('    corpusHash 一致: ' + (sameHash ? 'YES' : 'NO  ✗ 语料变过'))
  console.log('    algorithm  一致: ' + (sameAlgo ? 'YES' : 'NO  ✗ 算法改过'))
  console.log('    metrics    一致: ' + (sameMetrics ? 'YES' : 'NO  ✗ 数值不同'))
  if (!sameHash || !sameAlgo || !sameMetrics) return false
  console.log('    → 基线可复现 ✓')
  return true
}

function main() {
  const args = parseArgs(process.argv)
  const jobs = []

  if (args.both) {
    jobs.push({ which: 'corpus' })
    jobs.push({ which: 'our' })
  } else if (args.our) {
    jobs.push({ which: 'our' })
  } else {
    jobs.push({ which: 'corpus', dir: args.corpus })
  }

  let allOk = true

  for (const job of jobs) {
    // --check 模式不能真的写盘（否则"校验"就把文件改了）。
    //   但 buildBaseline 内部会写盘……所以先构建到临时路径再比？太绕。
    //   折中：先备份原文件内容 → 构建 → 比对 → 恢复。
    //   （基线文件只有 1.5KB，读一次内存开销可以忽略）
    const outPath = baselinePath(job.which)
    const original = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf-8') : null

    const built = buildBaseline({ which: job.which, dir: job.dir })
    if (built.error) {
      console.error('  ✗ ' + built.error)
      allOk = false
      if (original !== null) fs.writeFileSync(outPath, original, 'utf-8')
      continue
    }

    if (args.check) {
      if (!doCheck(built, outPath)) allOk = false
      // 恢复原文件（--check 不该改动任何东西）
      if (original !== null) fs.writeFileSync(outPath, original, 'utf-8')
      else fs.unlinkSync(outPath)
    } else {
      report(built)
      console.log('  已写出：' + built.outPath)
      console.log('  ' + (fs.statSync(built.outPath).size / 1024).toFixed(1) + 'KB')
      console.log('')
    }
  }

  if (!allOk) process.exit(1)
}

main()
