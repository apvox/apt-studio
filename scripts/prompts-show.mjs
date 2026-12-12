#!/usr/bin/env node
/**
 * 打印模型此刻实际收到的 L0 规则，用于核对提示词副本是否生效。
 *
 *   node scripts/prompts-show.mjs           # 打印 L0（每章必达的那段）
 *   node scripts/prompts-show.mjs --full    # 连按需取的全量规则一起打印
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const LIVE_TOOL = path.join(os.homedir(), '.config', 'wuqiao', 'tools', 'novel-core.js')

if (!fs.existsSync(LIVE_TOOL)) {
  console.error(`✗ 找不到运行时工具：${LIVE_TOOL}\n  先跑 npm run prompts:sync`)
  process.exit(1)
}

const core = require(LIVE_TOOL)
const l0 = core.styleRulesL0()
const full = typeof core.styleRulesFull === 'function' ? core.styleRulesFull() : ''

console.log('─'.repeat(72))
console.log(`L0 · ${l0.length} 字符（每章经 novel_read_state 必达）`)
console.log('─'.repeat(72))
console.log(l0)

if (process.argv.includes('--full')) {
  console.log('')
  console.log('─'.repeat(72))
  console.log(`全量 · ${full.length} 字符（按需，走 novel_get_style_rules）`)
  console.log('─'.repeat(72))
  console.log(full)
} else if (full) {
  console.log('')
  console.log(`（另有全量规则 ${full.length} 字符，按需取；加 --full 一起看）`)
}
