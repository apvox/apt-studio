import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 删章销账的**集成**测试：真读真写，走的是主进程运行时用的那条加载链
 * （`chapter-ledger` → require `novel-core`），不是把逻辑复述一遍。
 *
 * 为什么需要它：`chapter:delete` 删正文之后要销摘要 / 时间线 / 世界观，
 * 这段以前只有单测覆盖 novel-core 的零件，「界面删一章 → 账真的销了」没有任何门。
 * 它们之间只靠一句注释连着，改回"只删文件不销账"测试是全绿的。
 */

const here = path.dirname(fileURLToPath(import.meta.url))
/* factoryTemplateDir() 靠 APP_ROOT 找 resources-extra；这里显式指到仓库根，
   免得测试的被测对象跟着 cwd 漂。 */
process.env.APP_ROOT = path.resolve(here, '../../..')

const { retractChapterLedger } = await import('../chapter-ledger')

const SUMMARY = [
  '## 第1章 开端',
  '主角出门。',
  '',
  '## 第2章 冲突',
  '主角遇到对手。',
  '',
  '## 第3章 收束',
  '主角回家。',
  '',
].join('\n')

const TIMELINE = [
  { chapter: 1, type: 'event', text: '出门' },
  { chapter: 2, type: 'event', text: '遇到对手' },
  { chapter: 2, type: 'char_state', text: '主角受伤' },
  { chapter: 3, type: 'event', text: '回家' },
].map((o) => JSON.stringify(o)).join('\n') + '\n'

const WORLD = [
  '# 世界观',
  '',
  '## 第1章 开端',
  '王城在东。',
  '',
  '## 第2章 冲突',
  '黑塔出现。',
  '',
  '## 第3章 收束',
  '王城重建。',
  '',
].join('\n')

function makeBook(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'wuqiao-ledger-'))
  const info = path.join(root, '小说资料')
  mkdirSync(info, { recursive: true })
  writeFileSync(path.join(info, '章节摘要.md'), SUMMARY, 'utf8')
  writeFileSync(path.join(info, '时间线.jsonl'), TIMELINE, 'utf8')
  writeFileSync(path.join(info, '世界观.md'), WORLD, 'utf8')
  writeFileSync(path.join(info, '伏笔.md'), '# 伏笔\n\n## 第2章 铜钥匙\n未回收。\n', 'utf8')
  return root
}

describe('删章销账：界面删一章，账跟着走', () => {
  it('摘要那一节、时间线那一章、世界观那一节一起销掉，其余章节不动', () => {
    const root = makeBook()
    try {
      const result = retractChapterLedger(root, 2)
      expect(result.error).toBeUndefined()
      // 时间线 2 条 + 摘要 1 节
      expect(result.entries).toBe(3)
      expect(result.world).toBe(1)

      const summary = readFileSync(path.join(root, '小说资料', '章节摘要.md'), 'utf8')
      expect(summary).toContain('## 第1章 开端')
      expect(summary).toContain('## 第3章 收束')
      expect(summary).not.toContain('主角遇到对手')
      expect(summary).not.toContain('## 第2章')

      const timeline = readFileSync(path.join(root, '小说资料', '时间线.jsonl'), 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as { chapter: number })
      expect(timeline.map((o) => o.chapter)).toEqual([1, 3])

      const world = readFileSync(path.join(root, '小说资料', '世界观.md'), 'utf8')
      expect(world).toContain('王城在东')
      expect(world).toContain('王城重建')
      expect(world).not.toContain('黑塔出现')

      // 无论销成没销成，动手之前都得留底：删错了还能捞回来
      const backupDir = path.join(root, '.wuqiao', 'backup')
      expect(existsSync(backupDir)).toBe(true)
      expect(readdirSync(backupDir).length).toBeGreaterThanOrEqual(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('销第二次是空操作：不重复删别的章、不报错', () => {
    const root = makeBook()
    try {
      expect(retractChapterLedger(root, 2).error).toBeUndefined()
      const again = retractChapterLedger(root, 2)
      expect(again.error).toBeUndefined()
      expect(again.entries).toBe(0)
      expect(again.world).toBe(0)
      // 第 1、3 章仍在
      const summary = readFileSync(path.join(root, '小说资料', '章节摘要.md'), 'utf8')
      expect(summary).toContain('## 第1章')
      expect(summary).toContain('## 第3章')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('账本文件本来就不存在：不抛异常、返回 0', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'wuqiao-ledger-empty-'))
    try {
      const result = retractChapterLedger(root, 5)
      expect(result).toEqual({ entries: 0, world: 0 })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('章号不合法时明确报错，不去碰任何文件', () => {
    const root = makeBook()
    try {
      const result = retractChapterLedger(root, 0)
      expect(result.entries).toBe(0)
      expect(result.error).toContain('章号不合法')
      expect(readFileSync(path.join(root, '小说资料', '章节摘要.md'), 'utf8')).toBe(SUMMARY)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
