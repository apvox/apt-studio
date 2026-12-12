import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 终审修复的回归测试（对应审计报告 04 的 P1/P2 条目）。
 *
 * 与 novel-core.test.ts 同样的加载方式：CJS 源码复制成 .cjs 再 require。
 * 每个用例一个临时书目录，不碰真实书库。
 */

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SOURCE_JS = path.resolve(__dirname, '..', 'novel-core.js')

let loaderDir: string
let core: ReturnType<typeof require>
let book: string

beforeAll(() => {
  loaderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wuqiao-fixes-loader-'))
  const cjsPath = path.join(loaderDir, 'novel-core.cjs')
  fs.copyFileSync(SOURCE_JS, cjsPath)
  core = require(cjsPath)
})

afterAll(() => {
  fs.rmSync(loaderDir, { recursive: true, force: true })
})

beforeEach(() => {
  book = fs.mkdtempSync(path.join(os.tmpdir(), 'wuqiao-fix-book-'))
  fs.mkdirSync(path.join(book, '小说资料'), { recursive: true })
  fs.mkdirSync(path.join(book, '章节内容'), { recursive: true })
})

afterEach(() => {
  fs.rmSync(book, { recursive: true, force: true })
})

const write = (rel: string, body: string) => fs.writeFileSync(path.join(book, rel), body, 'utf-8')
const read = (rel: string) => {
  try { return fs.readFileSync(path.join(book, rel), 'utf-8') } catch { return '' }
}

describe('伏笔：长弧不自动封账、短核心词不误收', () => {
  const TABLE = [
    '# 伏笔档案',
    '',
    '1｜死亡存根｜第1章｜第30章（半）+卷五（全）｜谁替他死｜未埋',
    '2｜铜钥匙｜第5章｜第20章｜开门｜未埋',
    '3｜钥匙｜第8章｜第20章｜开锁｜未埋',
  ].join('\n')

  it('长弧只提示不回收，短弧照常回收', () => {
    write('小说资料/伏笔.md', TABLE)
    const marked = core.autoRecycleDue(30, '他摸了摸铜钥匙。那张死亡存根压在抽屉最底层。', book)
    expect(marked).toEqual(['铜钥匙'])
    const after = read('小说资料/伏笔.md')
    expect(after).toContain('1｜死亡存根｜第1章｜第30章（半）+卷五（全）｜谁替他死｜未埋')
    expect(after).toMatch(/2｜铜钥匙.*已回收/)
  })

  it('2 字核心词不做自动回收（钥匙扣不是钥匙）', () => {
    write('小说资料/伏笔.md', TABLE)
    const marked = core.autoRecycleDue(30, '他把钥匙扣挂在腰上，钥匙扣上还有旧徽章。', book)
    expect(marked).not.toContain('钥匙')
  })
})

describe('addForeshadow：表格行也参与去重', () => {
  it('同核心的表格伏笔不再追加新行', () => {
    write('小说资料/伏笔.md', '1｜死亡存根｜第1章｜第30章（半）+卷五（全）｜谁替他死｜未埋\n')
    const before = read('小说资料/伏笔.md')
    const line = core.addForeshadow('死亡存根（替死协议）', '他又翻出那张存根', 40, null, book)
    expect(line).toBe('')
    expect(read('小说资料/伏笔.md')).toBe(before)
  })
})

describe('人物库写回：短名不落到长名小节', () => {
  const CAST = ['# 人物库', '', '## 林舟', '- 当前状态：在公司加班', '', '## 林', '- 当前状态：在家', ''].join('\n')

  it('写回「林」落在「林」小节', () => {
    write('小说资料/人物库.md', CAST)
    core.writebackCharacters([{ name: '林', change: '出门查案', confidence: 0.9 }], 2, book)
    const body = read('小说资料/人物库.md')
    const lin = body.slice(body.indexOf('## 林\n'))
    expect(lin).toContain('出门查案')
    expect(body.slice(body.indexOf('## 林舟'), body.indexOf('## 林\n'))).toContain('在公司加班')
  })

  it('带括注的标题仍然精确命中', () => {
    write('小说资料/人物库.md', '## 沈渡（主角）\n- 当前状态：旧\n')
    core.writebackCharacters([{ name: '沈渡', change: '新的状态' }], 3, book)
    expect(read('小说资料/人物库.md')).toContain('新的状态')
  })

  it('互为前缀且无精确名时不猜，保留原样', () => {
    const cast = '## 林舟\n- 当前状态：甲\n\n## 林森\n- 当前状态：乙\n'
    write('小说资料/人物库.md', cast)
    core.writebackCharacters([{ name: '林', change: '丙' }], 4, book)
    expect(read('小说资料/人物库.md')).toBe(cast)
  })
})

describe('writebackWorld：同 type 不同内容都保留', () => {
  it('两条 info 不互相顶替', () => {
    write('小说资料/世界观.md', '# 世界观\n')
    core.writebackWorld([
      { type: 'info', content: '城门在子时关' },
      { type: 'info', content: '河面结冰' },
    ], 7, book)
    const body = read('小说资料/世界观.md')
    expect(body).toContain('城门在子时关')
    expect(body).toContain('河面结冰')
  })
})

describe('删章：回灌账一起撤', () => {
  it('摘要块、时间线、世界观小节都清掉', () => {
    write('章节内容/第2章.md', '正文' + '字'.repeat(300))
    write('小说资料/章节摘要.md', '### 第1章\n开局\n\n### 第2章\n第二章发生的事\n\n### 第3章\n后面\n')
    write('小说资料/时间线.jsonl', [
      JSON.stringify({ chapter: 1, type: 'event', change: '开局' }),
      JSON.stringify({ chapter: 2, type: 'event', change: '第二章事件' }),
      JSON.stringify({ chapter: 2, type: 'knowledge', change: '谁知道了什么' }),
      JSON.stringify({ chapter: 3, type: 'event', change: '第三章事件' }),
    ].join('\n') + '\n')
    write('小说资料/世界观.md', '# 世界观\n\n## 世界状态更新（第1章）\n- info：旧\n\n## 世界状态更新（第2章）\n- info：要被撤掉\n')
    write('小说资料/细纲.md', '## 第2章《测试》\n写点什么 ✅\n')

    const result = core.deleteChapter(2, book)
    expect(result.ok).toBe(true)
    expect(result.stateCleared.entries).toBeGreaterThanOrEqual(2)
    expect(read('小说资料/章节摘要.md')).not.toContain('第二章发生的事')
    expect(read('小说资料/时间线.jsonl')).not.toContain('"chapter":2')
    expect(read('小说资料/世界观.md')).not.toContain('要被撤掉')
    expect(read('小说资料/世界观.md')).toContain('世界状态更新（第1章）')
  })
})

describe('中文数字章号', () => {
  it('细纲/正文/文件名三种位置都认', () => {
    expect(core.findChapterHeading('## 第十二章《夜班》')).toEqual({ n: 12, kind: 'h' })
    expect(core.findChapterHeading('### 第一百零一章')).toEqual({ n: 101, kind: 'h' })
    fs.writeFileSync(path.join(book, '章节内容', '第十二章.md'), '正文', 'utf-8')
    expect(core.listChapterNumbers(book)).toEqual([12])
  })

  it('中文数字解析边界', () => {
    expect(core.cnNumeralToArabic('十')).toBe(10)
    expect(core.cnNumeralToArabic('二十三')).toBe(23)
    expect(core.cnNumeralToArabic('一百零一')).toBe(101)
    expect(core.cnNumeralToArabic('二百五十')).toBe(250)
  })

  /* 回归：listChapters 放行「第十二章.md」，但下一章 / 最近章两处以前用
     `f.match(/\d+/)[0]` 取号，遇到中文数字文件名直接 TypeError——批量连写、
     预检、读状态、写下一章全都会在打开这本书时崩。 */
  it('下一章号与最近章节：中文数字文件名不抛异常', () => {
    fs.writeFileSync(path.join(book, '章节内容', '第十一章.md'), '正文一', 'utf-8')
    fs.writeFileSync(path.join(book, '章节内容', '第十二章.md'), '正文二', 'utf-8')

    expect(() => core.nextChapterNumber(book)).not.toThrow()
    // 1..10 缺号，先补最靠前的空号
    expect(core.nextChapterNumber(book)).toBe(1)

    const recent = core.readRecentChapters(2, book)
    expect(recent.map((c: { number: number }) => c.number)).toEqual([11, 12])
    expect(recent[1].content).toContain('正文二')
  })

  it('章号连续时下一章是 max+1（中文数字也参与）', () => {
    fs.writeFileSync(path.join(book, '章节内容', '第一章.md'), '一', 'utf-8')
    fs.writeFileSync(path.join(book, '章节内容', '第二章.md'), '二', 'utf-8')
    expect(core.nextChapterNumber(book)).toBe(3)
  })
})

describe('大纲注入：任何兜底路径都不许退全文', () => {
  it('没有小标题时只给开头一段，不给后卷剧情', () => {
    write('小说资料/大纲.md', [
      '高概念：一个夜班店员每天替死人打印讣告。',
      '核心引擎：讣告上的死法会在三天内应验。',
      '',
      '卷五：主角发现打印店老板就是第一个死者。',
    ].join('\n'))
    const r = core.readOutlineForChapter(5, book)
    expect(r.truncated).toBe(true)
    expect(r.text).toContain('高概念')
    expect(r.text).not.toContain('卷五')
  })

  it('结构对不上时给第一节，不整份返回', () => {
    write('小说资料/大纲.md', [
      '# 我的大纲',
      '随手记：主角叫林哲。',
      '',
      '## 卷五（第121-150章）',
      '林哲最后烧掉打印店。',
    ].join('\n'))
    const r = core.readOutlineForChapter(3, book)
    expect(r.text).not.toContain('烧掉打印店')
  })
})

describe('回灌失败标记：坏文件先备份，不吞掉别章记录', () => {
  it('JSON 坏了也能写入新标记，且原文件留了备份', () => {
    fs.mkdirSync(path.join(book, '.wuqiao'), { recursive: true })
    fs.writeFileSync(path.join(book, '.wuqiao', 'reflow-failed.json'), '{坏掉的', 'utf-8')
    core.markReflowFailed(7, '摘要写失败', book)
    const backups = fs.readdirSync(path.join(book, '.wuqiao')).filter(n => n.includes('.corrupt-'))
    expect(backups.length).toBe(1)
    expect(core.readReflowFailures(book)['7'].reason).toContain('摘要写失败')
  })
})

describe('账本快照：0 字节占位文件回滚时不会被删', () => {
  it('空文件 existed=true，回滚保留文件', () => {
    write('小说资料/章节摘要.md', '')
    const snap = core.snapshotStateFiles(book)
    const summary = snap.find((s: { name: string }) => s.name === '章节摘要.md')
    expect(summary.existed).toBe(true)
    core.restoreStateFiles(snap)
    expect(fs.existsSync(path.join(book, '小说资料', '章节摘要.md'))).toBe(true)
  })
})

describe('细纲数字自检：plan 阶段就发现「唯一数字」漏列', () => {
  const plan = [
    '## 第1章《夜班》',
    '时间账：23:40 交班，还剩 20 分钟。',
    '事实表：柜台上 3 件包裹。',
    '唯一数字：23、40、3',
  ].join('\n')

  it('漏列时间账里的数字会被点出来（不会等到写章才误报）', () => {
    const audit = core.planNumberAudit(plan)
    expect(audit.checked).toBe(true)
    expect(audit.extra).toEqual(['20'])
  })

  it('全列齐时通过；章节号与行首序号不参与判定', () => {
    const ok = core.planNumberAudit(plan.replace('唯一数字：23、40、3', '唯一数字：23、40、20、3'))
    expect(ok.checked).toBe(true)
    expect(ok.extra).toEqual([])
    const withList = ok && core.planNumberAudit(plan.replace('唯一数字：23、40、3', '唯一数字：23、40、20、3\n1. 开场：23:40'))
    expect(withList.extra).toEqual([])
  })

  it('没有唯一数字行时返回 checked=false（不假装查过）', () => {
    expect(core.planNumberAudit('## 第1章\n时间账：23:40').checked).toBe(false)
  })
})

describe('章名落账：写章时把细纲标题记进 chapter-titles.json', () => {
  const titlesPath = () => path.join(book, '.wuqiao', 'chapter-titles.json')

  it('缺项时写入，去掉书名号', () => {
    expect(core.recordChapterTitle(book, '第1章.md', '《柜台上那个会敲的包裹》')).toBe('written')
    expect(JSON.parse(fs.readFileSync(titlesPath(), 'utf-8'))).toEqual({
      '第1章.md': '柜台上那个会敲的包裹',
    })
  })

  it('作者改过的章名不被覆盖', () => {
    fs.mkdirSync(path.join(book, '.wuqiao'), { recursive: true })
    fs.writeFileSync(titlesPath(), JSON.stringify({ '第1章.md': '作者改的名字' }), 'utf-8')
    expect(core.recordChapterTitle(book, '第1章.md', '《细纲里的名字》')).toBe('existing')
    expect(JSON.parse(fs.readFileSync(titlesPath(), 'utf-8'))['第1章.md']).toBe('作者改的名字')
  })

  it('空标题不写；JSON 坏了不乱写（免得冲掉别的章名）', () => {
    expect(core.recordChapterTitle(book, '第2章.md', '')).toBe('skipped')
    fs.mkdirSync(path.join(book, '.wuqiao'), { recursive: true })
    fs.writeFileSync(titlesPath(), '{坏掉的', 'utf-8')
    expect(core.recordChapterTitle(book, '第2章.md', '《夜班》')).toBe('bad-json')
    expect(fs.readFileSync(titlesPath(), 'utf-8')).toBe('{坏掉的')
  })
})
