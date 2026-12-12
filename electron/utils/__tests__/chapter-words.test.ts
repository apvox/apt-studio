import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  countWords,
  forgetChapterWords,
  readChapterWords,
  statAndCountChapters,
} from '../chapter-words'

function tempRoot(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'wuqiao-words-'))
}

describe('readChapterWords 三态', () => {
  it('ok：读到正文，字数按去空白口径算', async () => {
    const root = tempRoot()
    try {
      const file = path.join(root, '第1章.md')
      writeFileSync(file, '  雪落  满山人 \n', 'utf8')
      const result = await readChapterWords(file)
      expect(result.status).toBe('ok')
      if (result.status === 'ok') expect(result.words).toBe(countWords('  雪落  满山人 \n'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('missing：文件不存在，不带 error 字段', async () => {
    const root = tempRoot()
    try {
      const result = await readChapterWords(path.join(root, 'no-such.md'))
      expect(result.status).toBe('missing')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('error：目录路径当文件读，带错误原因，不与 missing 混淆', async () => {
    const root = tempRoot()
    try {
      const result = await readChapterWords(root)
      expect(result.status).toBe('error')
      if (result.status === 'error') expect(result.error).toBeTruthy()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('forgetChapterWords 缓存失效', () => {
  it('单章失效：只清这一章，改文件后重新统计拿到新字数，另一章缓存不受连累', async () => {
    const root = tempRoot()
    try {
      const f1 = path.join(root, '第1章.md')
      const f2 = path.join(root, '第2章.md')
      writeFileSync(f1, '第一章旧内容甲', 'utf8')
      writeFileSync(f2, '第二章旧内容乙', 'utf8')

      // 先把两份字数写进共享缓存
      await statAndCountChapters(root, ['第1章.md', '第2章.md'])

      // 复用章号前 / 删章后，旧缓存必须作废；这里只动第 1 章
      writeFileSync(f1, '第一章全新内容更长一些', 'utf8')
      forgetChapterWords(root, '第1章.md')

      const after = await statAndCountChapters(root, ['第1章.md', '第2章.md'])
      expect(after.find((s) => s.name === '第1章.md')?.words).toBe(countWords('第一章全新内容更长一些'))
      expect(after.find((s) => s.name === '第2章.md')?.words).toBe(countWords('第二章旧内容乙'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('整书失效：不传文件名清空这本书的全部缓存，两章都按新内容重算', async () => {
    const root = tempRoot()
    try {
      const f1 = path.join(root, '第1章.md')
      const f2 = path.join(root, '第2章.md')
      writeFileSync(f1, '旧一', 'utf8')
      writeFileSync(f2, '旧二', 'utf8')
      await statAndCountChapters(root, ['第1章.md', '第2章.md'])

      writeFileSync(f1, '新一新一新一', 'utf8')
      writeFileSync(f2, '新二新二', 'utf8')
      forgetChapterWords(root)

      const after = await statAndCountChapters(root, ['第1章.md', '第2章.md'])
      expect(after.find((s) => s.name === '第1章.md')?.words).toBe(countWords('新一新一新一'))
      expect(after.find((s) => s.name === '第2章.md')?.words).toBe(countWords('新二新二'))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
