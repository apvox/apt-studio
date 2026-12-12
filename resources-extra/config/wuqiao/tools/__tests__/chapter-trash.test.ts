/**
 * 章节回收站：列表 / 恢复 / 永久删 / 按天清理。
 *
 * 被测 novel-core.js 是 CJS、包根是 "type": "module"，所以复制成 .cjs 再 require
 * （同 novel-delete-chapter.test.ts）。每个用例独立临时书目录，不碰真实书库。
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
let core: ReturnType<typeof require>
let bookDir: string

beforeAll(() => {
  loaderDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-trash-loader-'))
  const cjsPath = path.join(loaderDir, 'novel-core.cjs')
  fs.copyFileSync(SOURCE_JS, cjsPath)
  core = require(cjsPath)
})

afterAll(() => {
  fs.rmSync(loaderDir, { recursive: true, force: true })
})

beforeEach(() => {
  bookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-trash-book-'))
  fs.mkdirSync(path.join(bookDir, '章节内容'))
  fs.mkdirSync(path.join(bookDir, '小说资料'))
  fs.mkdirSync(path.join(bookDir, '.wuqiao'))
})

afterEach(() => {
  fs.rmSync(bookDir, { recursive: true, force: true })
})

function putChapter(name: string, body: string) {
  fs.writeFileSync(path.join(bookDir, '章节内容', name), body, 'utf-8')
}

function putTitle(file: string, title: string) {
  const p = path.join(bookDir, '.wuqiao', 'chapter-titles.json')
  const current = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf-8')) : {}
  current[file] = title
  fs.writeFileSync(p, JSON.stringify(current, null, 2), 'utf-8')
}

function trashFile(name: string): string {
  return path.join(bookDir, '.wuqiao-trash', 'chapters', name)
}

describe('列表', () => {
  it('删完之后能列出来，带原名、章名与删除时间', () => {
    putChapter('第3章.md', '第三章正文。')
    putTitle('第3章.md', '夜航')
    expect(core.deleteChapter(3, bookDir).ok).toBe(true)

    const items = core.listChapterTrash(bookDir)
    expect(items).toHaveLength(1)
    expect(items[0].originalFile).toBe('第3章.md')
    expect(items[0].title).toBe('夜航')
    expect(items[0].chapterNumber).toBe(3)
    expect(Number.isNaN(Date.parse(items[0].deletedAt))).toBe(false)
    expect(items[0].size).toBeGreaterThan(0)
  })

  it('一本没删过章的书返回空数组，不抛错', () => {
    expect(core.listChapterTrash(bookDir)).toEqual([])
  })

  it('索引丢了也能从文件名反推原名与时间', () => {
    fs.mkdirSync(path.dirname(trashFile('x')), { recursive: true })
    fs.writeFileSync(trashFile('20260102-030405-第9章.md'), '正文', 'utf-8')

    const [item] = core.listChapterTrash(bookDir)
    expect(item.originalFile).toBe('第9章.md')
    expect(item.chapterNumber).toBe(9)
    /* deletedAt 是 UTC ISO；界面按本地时间显示，这里按本地分量对拍 */
    const when = new Date(item.deletedAt)
    expect([when.getFullYear(), when.getMonth() + 1, when.getDate(), when.getHours(), when.getMinutes()])
      .toEqual([2026, 1, 2, 3, 4])
  })
})

describe('恢复', () => {
  it('原名空闲时按原名回 章节内容/，正文逐字一致', () => {
    const body = '恢复后必须一字不差。'
    putChapter('第3章.md', body)
    core.deleteChapter(3, bookDir)
    const [item] = core.listChapterTrash(bookDir)

    const res = core.restoreChapterFromTrash(bookDir, item.trashName)
    expect(res.ok).toBe(true)
    expect(res.restoredAs).toBe('第3章.md')
    expect(res.renamed).toBe(false)
    expect(fs.readFileSync(path.join(bookDir, '章节内容', '第3章.md'), 'utf-8')).toBe(body)
    expect(core.listChapterTrash(bookDir)).toEqual([])
  })

  it('原章号被新章占了：旧稿排到末尾成为第 5 章，两份都可见', () => {
    putChapter('第3章.md', '旧稿。')
    core.deleteChapter(3, bookDir)
    putChapter('第3章.md', '新稿。')
    putChapter('第4章.md', '第四章。')
    const [item] = core.listChapterTrash(bookDir)

    const res = core.restoreChapterFromTrash(bookDir, item.trashName)
    expect(res.ok).toBe(true)
    expect(res.restoredAs).toBe('第5章.md')
    expect(res.renumbered).toBe(true)
    expect(fs.readFileSync(path.join(bookDir, '章节内容', '第5章.md'), 'utf-8')).toBe('旧稿。')
    expect(fs.readFileSync(path.join(bookDir, '章节内容', '第3章.md'), 'utf-8')).toBe('新稿。')
    /* 不再产生 `第3章-恢复.md` 这种隐身变体 */
    expect(fs.existsSync(path.join(bookDir, '章节内容', '第3章-恢复.md'))).toBe(false)
  })

  it('两次同号恢复依次排到末尾，互不覆盖', () => {
    putChapter('第3章.md', '旧稿 A。')
    core.deleteChapter(3, bookDir)
    putChapter('第3章.md', '旧稿 B。')
    core.deleteChapter(3, bookDir)
    putChapter('第3章.md', '新稿。')
    const items = core.listChapterTrash(bookDir)
    expect(items).toHaveLength(2)

    /* items 新 → 旧：先恢复 B，再恢复 A */
    const first = core.restoreChapterFromTrash(bookDir, items[0].trashName)
    const second = core.restoreChapterFromTrash(bookDir, items[1].trashName)
    expect(first.restoredAs).toBe('第4章.md')
    expect(second.restoredAs).toBe('第5章.md')
    expect([first.renumbered, second.renumbered]).toEqual([true, true])
    expect(fs.readFileSync(path.join(bookDir, '章节内容', '第4章.md'), 'utf-8')).toBe('旧稿 B。')
    expect(fs.readFileSync(path.join(bookDir, '章节内容', '第5章.md'), 'utf-8')).toBe('旧稿 A。')
  })

  it('回收站里的文件已经被手动清掉：返回可读错误，不抛异常', () => {
    const res = core.restoreChapterFromTrash(bookDir, '20260101-000000-第3章.md')
    expect(res.ok).toBe(false)
    expect(res.error).toContain('回收站')
  })

  it('文件名带路径分隔符直接拒绝，不越界读写', () => {
    const res = core.restoreChapterFromTrash(bookDir, '../第3章.md')
    expect(res.ok).toBe(false)
    expect(res.error).toContain('不合法')
  })
})

describe('永久删除与清空', () => {
  it('永久删一项：文件没了、列表空了，其它项不受影响', () => {
    putChapter('第3章.md', '三。')
    putChapter('第4章.md', '四。')
    core.deleteChapter(3, bookDir)
    core.deleteChapter(4, bookDir)
    const items = core.listChapterTrash(bookDir)
    expect(items).toHaveLength(2)

    const target = items.find((i: { originalFile: string }) => i.originalFile === '第3章.md')
    const res = core.deleteChapterTrashItem(bookDir, target.trashName)
    expect(res.ok).toBe(true)
    expect(fs.existsSync(trashFile(target.trashName))).toBe(false)
    expect(core.listChapterTrash(bookDir).map((i: { originalFile: string }) => i.originalFile)).toEqual(['第4章.md'])
  })

  it('拒绝删索引文件：只认 .md，索引不是章', () => {
    putChapter('第3章.md', '三。')
    core.deleteChapter(3, bookDir)
    expect(core.deleteChapterTrashItem(bookDir, '.index.json').ok).toBe(false)
    expect(core.listChapterTrash(bookDir)).toHaveLength(1)
  })

  it('清空：全删，返回删了几项', () => {
    putChapter('第3章.md', '三。')
    putChapter('第4章.md', '四。')
    core.deleteChapter(3, bookDir)
    core.deleteChapter(4, bookDir)

    const res = core.emptyChapterTrash(bookDir, 0)
    expect(res).toMatchObject({ removed: 2, kept: 0 })
    expect(core.listChapterTrash(bookDir)).toEqual([])
  })

  it('按保留天数清：只删早于 N 天前的，新删的留着', () => {
    putChapter('第3章.md', '三。')
    putChapter('第4章.md', '四。')
    core.deleteChapter(3, bookDir)
    core.deleteChapter(4, bookDir)
    const items = core.listChapterTrash(bookDir)

    /* 把其中一项的删除时间改到 40 天前（直接改索引，模拟“很久以前删的”） */
    const indexPath = path.join(bookDir, '.wuqiao-trash', 'chapters', '.index.json')
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf-8'))
    const oldName = items[0].trashName
    index[oldName].deletedAt = new Date(Date.now() - 40 * 86400000).toISOString()
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2), 'utf-8')

    const res = core.emptyChapterTrash(bookDir, 30)
    expect(res).toMatchObject({ removed: 1, kept: 1 })
    const rest = core.listChapterTrash(bookDir)
    expect(rest).toHaveLength(1)
    expect(rest[0].trashName).not.toBe(oldName)
  })

  it('prune 传 0 = 不自动清，一项都不少', () => {
    putChapter('第3章.md', '三。')
    core.deleteChapter(3, bookDir)
    expect(core.pruneChapterTrash(bookDir, 0)).toMatchObject({ removed: 0, kept: 1 })
    expect(core.listChapterTrash(bookDir)).toHaveLength(1)
  })
})

describe('AI 删章也记章名', () => {
  it('deleteChapter 走同一份回收站索引，恢复时带得回章名', () => {
    putChapter('第5章.md', '正文。')
    putTitle('第5章.md', '归舟')
    core.deleteChapter(5, bookDir)

    const [item] = core.listChapterTrash(bookDir)
    expect(item.title).toBe('归舟')
    const res = core.restoreChapterFromTrash(bookDir, item.trashName)
    expect(res.title).toBe('归舟')
  })
})
