#!/usr/bin/env node
/**
 * test-timeline-atomic.cjs —— 回归：重写旧章时的账本保护
 *
 * 守的是这一个洞（审计 WQ-BUG-02）：
 *   重写第 N 章会先 clearChapterEntries(N) 删掉旧记录，再走回灌写新的；
 *   回灌中途失败（模型超时/JSON 坏/写盘失败）就会留下"正文在、状态没了"的真空章。
 *
 * 保护机制从「只快照时间线」扩成「五份账本一起快照」
 *   （章节摘要 / 时间线 / 伏笔 / 人物库 / 世界观）——
 *   只回滚时间线时，已写回的人物库会留在新值，回执却说"状态是旧值"。
 *   本回归跟着改成 snapshotStateFiles / restoreStateFiles，并**多验一条**：
 *   人物库这类第二份账本也要能逐字节回到快照前。
 *
 * 判据（三条，任一不满足即失败）：
 *   ① 快照 → 清章 → 恢复，时间线与人物库都必须逐字节回到快照前；
 *   ② 失败标记必须按章 merge 写、可单章清除；
 *   ③ 原本没有时间线的书，恢复时不能凭空造出一个空文件。
 *
 * 跑法：node scripts/test-timeline-atomic.cjs（已挂在 npm run verify 里）
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const CORE = path.join(__dirname, '..', 'resources-extra', 'config', 'wuqiao', 'tools', 'novel-core.js')
const core = require(CORE)

let failed = 0
const check = (name, ok, extra) => {
  console.log(`  ${ok ? '✓' : '✗'} ${name}${extra ? '  ' + extra : ''}`)
  if (!ok) failed++
}

function freshBook(withTimeline) {
  const dir = path.join(os.tmpdir(), 'wuqiao-timeline-' + process.pid + '-' + Date.now())
  fs.mkdirSync(path.join(dir, '小说资料'), { recursive: true })
  const file = path.join(dir, '小说资料', '时间线.jsonl')
  if (withTimeline) {
    fs.writeFileSync(file, [
      JSON.stringify({ chapter: 1, type: 'char_state', entity: '甲', change: '在城里' }),
      JSON.stringify({ chapter: 1, type: 'knowledge', entity: '甲', change: '知道钥匙在抽屉' }),
      JSON.stringify({ chapter: 2, type: 'event', entity: '', change: '雨夜' }),
    ].join('\n') + '\n', 'utf-8')
  }
  // 第二份账本：验"回灌同时改了人物库"时也能一起回滚
  fs.writeFileSync(path.join(dir, '小说资料', '人物库.md'), '# 人物库\n\n## 甲\n- 在城里\n', 'utf-8')
  return { dir, file }
}

// ① 快照 → 清章 → 恢复
{
  const { dir, file } = freshBook(true)
  const original = fs.readFileSync(file, 'utf-8')
  const charsFile = path.join(dir, '小说资料', '人物库.md')
  const charsOriginal = fs.readFileSync(charsFile, 'utf-8')

  const snap = core.snapshotStateFiles(dir)
  core.clearChapterEntries(1, dir)
  fs.writeFileSync(charsFile, '# 人物库\n\n## 甲\n- 断手\n', 'utf-8')   // 模拟回灌写到一半

  const afterClear = fs.readFileSync(file, 'utf-8')
  check('清章后该章记录确实被删（3 行 → 1 行）', afterClear.trim().split('\n').length === 1)

  const res = core.restoreStateFiles(snap)
  check('恢复没有失败项', res.failed.length === 0, JSON.stringify(res.failed))
  check('恢复后时间线逐字节一致', fs.readFileSync(file, 'utf-8') === original)
  check('恢复后人物库逐字节一致（第二份账本也回来了）', fs.readFileSync(charsFile, 'utf-8') === charsOriginal)
  fs.rmSync(dir, { recursive: true, force: true })
}

// ② 失败标记 merge / 清除
{
  const { dir } = freshBook(true)
  core.markReflowFailed(3, 'LLM 超时', dir)
  core.markReflowFailed(5, 'JSON 解析失败', dir)
  const all = core.readReflowFailures(dir)
  check('两条标记并存（按章 merge，不互相覆盖）', !!all['3'] && !!all['5'], JSON.stringify(Object.keys(all)))
  check('标记里带原因', all['3'].reason === 'LLM 超时')
  core.clearReflowFailed(3, dir)
  const left = core.readReflowFailures(dir)
  check('单章清除只删自己', !left['3'] && !!left['5'])
  core.clearReflowFailed(5, dir)
  check('全清后为空对象', Object.keys(core.readReflowFailures(dir)).length === 0)
  fs.rmSync(dir, { recursive: true, force: true })
}

// ③ 没有时间线的书：恢复不该造出空文件
{
  const { dir, file } = freshBook(false)
  const snap = core.snapshotStateFiles(dir)
  core.restoreStateFiles(snap)
  check('原本没有时间线，恢复后仍然没有', !fs.existsSync(file))
  fs.rmSync(dir, { recursive: true, force: true })
}

if (failed) {
  console.error(`\n✗ 账本保护回归失败 ${failed} 项`)
  process.exit(1)
}
console.log('\n✓ 账本保护回归通过（3 组 9 项）')
