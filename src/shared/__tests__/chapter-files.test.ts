import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { chapterNumberOf, chapterVariants, cnNumeralToNumber, pickChapterFiles } from '../chapter-files'

describe('章节文件名：章号解析', () => {
  it('阿拉伯数字与中文数字都认（`第十二章.md` 这种旧书命名不能再隐形）', () => {
    expect(chapterNumberOf('第12章.md')).toBe(12)
    expect(chapterNumberOf('第十二章.md')).toBe(12)
    expect(chapterNumberOf('第一章.md')).toBe(1)
    expect(chapterNumberOf('第十章.md')).toBe(10)
    expect(chapterNumberOf('第二十章.md')).toBe(20)
    expect(chapterNumberOf('第一百零八章.md')).toBe(108)
    expect(chapterNumberOf('新书第7章.md')).toBe(7)
    expect(chapterNumberOf('第3章_另一版.md')).toBe(3)
    expect(chapterNumberOf('第十二章 血月.md')).toBe(12)
  })

  it('不是章节文件的一律 null（清单/设定/备份不进目录树）', () => {
    expect(chapterNumberOf('人物库.md')).toBeNull()
    expect(chapterNumberOf('细纲.md')).toBeNull()
    expect(chapterNumberOf('第0章.md')).toBeNull()
    expect(chapterNumberOf('第x章.md')).toBeNull()
    expect(chapterNumberOf('第3章.txt')).toBeNull()
  })

  it('中文数字换算：只服务章号，非法输入给 NaN', () => {
    expect(cnNumeralToNumber('十')).toBe(10)
    expect(cnNumeralToNumber('十五')).toBe(15)
    expect(cnNumeralToNumber('两')).toBe(2)
    expect(cnNumeralToNumber('')).toBeNaN()
    expect(cnNumeralToNumber('甲')).toBeNaN()
  })
})

describe('章节文件名：同一章多份变体的挑选', () => {
  it('正式版优先，其次旧命名正式版，最后才是变体（最短的那个）', () => {
    const picks = pickChapterFiles([
      '第3章_改造示范.md',
      '第3章_改造示范_v2.md',
      '第3章.md',
      '新书第4章.md',
      '第4章_另一版.md',
    ])
    expect(picks).toEqual([
      { n: 3, file: '第3章.md' },
      { n: 4, file: '新书第4章.md' },
    ])
  })

  it('只有中文数字版时也能挑出来', () => {
    expect(pickChapterFiles(['第十二章.md', '第十二章_旧.md'])).toEqual([{ n: 12, file: '第十二章.md' }])
  })

  it('变体全部收进同一章：删章要一起删，否则删完又冒出来', () => {
    const names = ['第3章.md', '第3章_另一版.md', '第十二章.md', '第4章.md']
    expect(chapterVariants(names, 3)).toEqual(['第3章.md', '第3章_另一版.md'])
    expect(chapterVariants(names, 12)).toEqual(['第十二章.md'])
    expect(chapterVariants(names, 9)).toEqual([])
  })
})

describe('与 AI 侧 novel-core 的口径一致（防两边再次分叉）', () => {
  const require = createRequire(import.meta.url)
  const corePath = path.join(process.cwd(), 'resources-extra', 'config', 'wuqiao', 'tools', 'novel-core.js')
  const core = require(corePath) as { chapterNumberFromName: (name: string) => number }

  const corpus = [
    '第1章.md', '第12章.md', '第十二章.md', '第一章.md', '第十章.md', '第二十章.md',
    '第一百零八章.md', '新书第7章.md', '第3章_另一版.md', '第十二章 血月.md',
    '第0章.md', '人物库.md', '第x章.md', '第 3 章.md',
  ]

  it('同一批文件名，两边解析出的章号必须一样', () => {
    for (const name of corpus) {
      const mine = chapterNumberOf(name)
      const theirs = core.chapterNumberFromName(name)
      const normalized = Number.isFinite(theirs) && theirs > 0 ? theirs : null
      expect({ name, n: mine }).toEqual({ name, n: normalized })
    }
  })

  it('唯一的刻意差异：本侧只认 .md（novel-core 只看前缀，`第3章.txt` 也会给 3）', () => {
    expect(chapterNumberOf('第3章.txt')).toBeNull()
    expect(core.chapterNumberFromName('第3章.txt')).toBe(3)
  })
})
