/**
 * 账本（章节摘要 / 时间线 / 世界观）销账与 upsert 的契约测试。
 *
 * 覆盖 修的四件事：
 *   ① 删章要销账（时间线 chapter=N 的行 + 摘要该章一节 + 世界观该章一节）
 *   ② 销账写盘前先备份（改错能捞回来）、写盘用原子替换
 *   ③ 摘要 upsert 与销账用同一份「这一章在哪」的判据（`## 第N章` 也要认）
 *   ④ 五份账本整体快照 / 逐份回滚（回灌失败时的兜底）
 *
 * novel-core.js 是 CJS，包根 package.json 是 module，直接 import 会被当 ESM 解析，
 * 所以拷成 .cjs 用 createRequire 加载（同 novel-delete-chapter.test.ts 的做法）。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SOURCE_JS = path.resolve(__dirname, '..', 'novel-core.js')

let loaderDir: string
let core: any
let book: string

beforeAll(() => {
  loaderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-ledger-loader-'))
  const cjs = path.join(loaderDir, 'novel-core.cjs')
  fs.copyFileSync(SOURCE_JS, cjs)
  core = require(cjs)
})

afterAll(() => {
  fs.rmSync(loaderDir, { recursive: true, force: true })
})

beforeEach(() => {
  book = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-ledger-book-'))
  fs.mkdirSync(path.join(book, '章节内容'))
  fs.mkdirSync(path.join(book, '小说资料'))
  fs.mkdirSync(path.join(book, '.wuqiao'))
})

afterEach(() => {
  fs.rmSync(book, { recursive: true, force: true })
})

const info = (name: string) => path.join(book, '小说资料', name)

function putSummary(text: string) {
  fs.writeFileSync(info('章节摘要.md'), text, 'utf-8')
}

describe('retractChapterState：删一章的账', () => {
  it('时间线只删 chapter=N 的行、摘要只删该章一节，别的章原样留着', () => {
    fs.writeFileSync(info('时间线.jsonl'), [
      JSON.stringify({ chapter: 1, type: 'event', change: '开局' }),
      JSON.stringify({ chapter: 2, type: 'event', change: '进城' }),
      JSON.stringify({ chapter: 2, type: 'char_state', entity: '林', change: '断手' }),
      JSON.stringify({ chapter: 3, type: 'event', change: '雪夜' }),
    ].join('\n') + '\n', 'utf-8')
    putSummary('### 第1章\n开局\n\n### 第2章\n进城\n\n### 第3章\n雪夜\n')

    const dropped = core.retractChapterState(book, 2)

    const lines = fs.readFileSync(info('时间线.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.map((l: any) => l.chapter)).toEqual([1, 3])
    const summary = fs.readFileSync(info('章节摘要.md'), 'utf-8')
    expect(summary).toContain('### 第1章')
    expect(summary).toContain('### 第3章')
    expect(summary).not.toContain('### 第2章')
    expect(dropped).toBe(3) // 2 行时间线 + 1 节摘要
  })

  it('`## 第N章` 这种写法也认（以前只认 ###，销不掉）', () => {
    putSummary('## 第2章 血月\n\n他走了。\n\n## 第3章 雪夜\n\n雪。\n')
    core.retractChapterState(book, 2)
    const summary = fs.readFileSync(info('章节摘要.md'), 'utf-8')
    expect(summary).not.toContain('第2章')
    expect(summary).toContain('第3章')
  })

  it('写盘前留备份（.wuqiao/backup/），删错了能捞回来', () => {
    putSummary('### 第2章\n进城\n')
    core.retractChapterState(book, 2)
    const backups = fs.readdirSync(path.join(book, '.wuqiao', 'backup'))
    expect(backups.some((f) => f.includes('章节摘要'))).toBe(true)
    const restored = fs.readFileSync(path.join(book, '.wuqiao', 'backup', backups[0]), 'utf-8')
    expect(restored).toBe('### 第2章\n进城\n')
  })

  it('文件不存在 / 没有这一章的账时不报错，返回 0', () => {
    expect(core.retractChapterState(book, 5)).toBe(0)
  })
})

describe('clearWorldSection：世界观里的该章小节', () => {
  it('只删含「第N章」的那个二级小节，别的小节不动', () => {
    fs.writeFileSync(info('世界观.md'), [
      '# 世界观', '', '## 总则', '山外有山。', '',
      '## 第2章 血月', '月亮变红。', '',
      '## 第3章 雪夜', '下雪了。', '',
    ].join('\n'), 'utf-8')

    expect(core.clearWorldSection(2, book)).toBe(1)
    const text = fs.readFileSync(info('世界观.md'), 'utf-8')
    expect(text).toContain('## 总则')
    expect(text).toContain('## 第3章 雪夜')
    expect(text).not.toContain('## 第2章')
    expect(fs.readdirSync(path.join(book, '.wuqiao', 'backup')).some((f) => f.includes('世界观'))).toBe(true)
  })
})

describe('upsertSummary：同一章不出现两块', () => {
  it('连续写两次只留一块（以前 append 出来的重复块会让模型读到两份冲突摘要）', () => {
    core.upsertSummary(2, '第一版摘要', book)
    core.upsertSummary(2, '第二版摘要', book)
    const text = fs.readFileSync(info('章节摘要.md'), 'utf-8')
    expect(text.match(/### 第2章/g)).toHaveLength(1)
    expect(text).toContain('第二版摘要')
    expect(text).not.toContain('第一版摘要')
  })

  it('已存在的 `## 第N章` 块被替换，而不是再追加一块', () => {
    putSummary('## 第7章 开头\n旧内容\n')
    core.upsertSummary(7, '新内容', book)
    const text = fs.readFileSync(info('章节摘要.md'), 'utf-8')
    expect(text.match(/第7章/g)).toHaveLength(1)
    expect(text).toContain('新内容')
    expect(text).not.toContain('旧内容')
  })
})

describe('账本整体快照 / 回滚', () => {
  it('五份账本都能回到拍快照那一刻（含"原本不存在"的文件被删回不存在）', () => {
    putSummary('### 第1章\n开局\n')
    fs.writeFileSync(info('人物库.md'), '# 人物库\n\n## 林\n- 断手\n', 'utf-8')

    const snap = core.snapshotStateFiles(book)
    expect(snap.map((s: any) => s.name)).toEqual(['章节摘要.md', '时间线.jsonl', '伏笔.md', '人物库.md', '世界观.md'])

    // 模拟回灌写了一半：摘要被换、人物库被改、时间线新建
    putSummary('### 第1章\n新摘要\n')
    fs.writeFileSync(info('人物库.md'), '# 人物库\n\n## 林\n- 完好\n', 'utf-8')
    fs.writeFileSync(info('时间线.jsonl'), JSON.stringify({ chapter: 1, type: 'event', change: 'x' }) + '\n', 'utf-8')

    const res = core.restoreStateFiles(snap)
    expect(res.failed).toEqual([])
    expect(fs.readFileSync(info('章节摘要.md'), 'utf-8')).toContain('开局')
    expect(fs.readFileSync(info('人物库.md'), 'utf-8')).toContain('断手')
    expect(fs.existsSync(info('时间线.jsonl'))).toBe(false)
  })
})
